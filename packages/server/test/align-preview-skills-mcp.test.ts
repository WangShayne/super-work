import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SuperWorkKernel,
  inferPreviewCommandFromPackageJson,
  isReadOnlyMcpTool,
  nowIso,
} from "@super-work/core";
import {
  FsArtifactStore,
  GitWorktreeProvider,
  HeuristicControlLLM,
  MockWorkerDriver,
  SqliteStateStore,
  WorktreePreviewManager,
  callBridgedMcpTool,
  discoverBridgedMcpTools,
  encodeRgbaPng,
  runGit,
} from "@super-work/drivers";
import { createServerApp } from "../src/app.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function createTempFixture() {
  const root = await mkdtemp(join(tmpdir(), "sw-align-preview-test-"));
  tempDirs.push(root);

  const repoDir = join(root, "demo-repo");
  const dataDir = join(root, "data");
  const globalSkillsDir = join(root, "global-skills");
  const mcpHomeDir = join(root, "home");

  await mkdir(join(repoDir, "src/components"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await mkdir(globalSkillsDir, { recursive: true });
  await mkdir(mcpHomeDir, { recursive: true });

  await writeFile(
    join(repoDir, "index.html"),
    `<!doctype html><html><body><h1>Demo Preview v1</h1></body></html>`,
    "utf8",
  );
  await writeFile(
    join(repoDir, "src/components/Button.tsx"),
    `export const Button = () => "<button>Click</button>";\n`,
    "utf8",
  );
  await writeFile(
    join(repoDir, "AGENTS.md"),
    `# Demo Repo Guidelines\n- Always keep components pure and accessible.\n`,
    "utf8",
  );

  await runGit(["init", "-b", "main"], repoDir);
  await runGit(["config", "user.email", "test@example.com"], repoDir);
  await runGit(["config", "user.name", "Super Work Test"], repoDir);
  await runGit(["add", "."], repoDir);
  await runGit(["commit", "-m", "chore: initial commit"], repoDir);

  const stateStore = new SqliteStateStore(join(dataDir, "super-work.db"));
  const artifactStore = new FsArtifactStore(join(dataDir, "artifacts"));
  const workspace = new GitWorktreeProvider(join(dataDir, "worktrees"), { globalSkillsDir });
  const previewProvider = new WorktreePreviewManager({ defaultTtlMinutes: 15 });

  const kernel = new SuperWorkKernel({
    stateStore,
    artifactStore,
    workspace,
    llm: new HeuristicControlLLM(),
    drivers: [new MockWorkerDriver()],
    outboxExecutor: {
      execute: async () => ({ commitSha: "abc1234" }),
    },
    previewProvider,
    dataDir,
  });

  const ts = nowIso();
  await stateStore.upsertRepo({
    id: "repo_demo",
    name: "demo-repo",
    rootPath: repoDir,
    baseBranch: "main",
    mode: "auto",
    defaultTemplate: "fast",
    preferredImplementEngine: "mock",
    preferredReviewEngine: "mock",
    verificationCommands: [],
    createdAt: ts,
    updatedAt: ts,
  });

  const makeSolidPng = (r: number, g: number, b: number): Uint8Array => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = r;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = 255;
    }
    return encodeRgbaPng(w, h, rgba);
  };

  let shotCall = 0;
  const app = createServerApp({
    kernel,
    stateStore,
    artifactStore,
    alignPreviewMcpOptions: {
      globalSkillsDir,
      mcpHomeDir,
      captureScreenshot: async () => {
        shotCall += 1;
        // First capture = AFTER (indigo), second capture = BEFORE (slate)
        return shotCall % 2 === 1 ? makeSolidPng(99, 102, 241) : makeSolidPng(24, 24, 27);
      },
    },
  });

  return {
    root,
    repoDir,
    dataDir,
    globalSkillsDir,
    mcpHomeDir,
    stateStore,
    artifactStore,
    workspace,
    previewProvider,
    kernel,
    app,
    makeSolidPng,
  };
}

describe("v1.9.5 Features — Interactive Align, Live Preview Pod 2.0, Skills & Read-Only MCP Bridge", () => {
  test("1. Progressive Spec Alignment (Round 1 -> Round 2) & AlignedSpec prompt/mandate persistence", async () => {
    const fx = await createTempFixture();
    try {
      // Round 1 alignment
      const r1Res = await fx.app.request("/api/specs/align", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoId: "repo_demo",
          requirement: "优化前端 Button.tsx 组件悬停交互样式并支持深色模式",
          mentionedPaths: ["src/components/Button.tsx"],
        }),
      });
      expect(r1Res.status).toBe(200);
      const r1Json = (await r1Res.json()) as {
        alignment: {
          round: number;
          canDeepen: boolean;
          questions: Array<{ id: string; question: string; options: string[] }>;
          draftContract: { lockedAllowedPaths: string[]; matchedFiles: string[] };
        };
      };
      expect(r1Json.alignment.round).toBe(1);
      expect(r1Json.alignment.canDeepen).toBe(true);
      expect(r1Json.alignment.questions.length).toBeGreaterThanOrEqual(2);
      expect(r1Json.alignment.questions.length).toBeLessThanOrEqual(3);
      expect(r1Json.alignment.draftContract.lockedAllowedPaths).toContain("src/components/Button.tsx");

      // Round 2 deepen without repeating Round 1 IDs
      const r1Decisions = r1Json.alignment.questions.map((q) => ({
        questionId: q.id,
        question: q.question,
        answer: q.options[0]!,
        round: 1,
      }));
      const r2Res = await fx.app.request("/api/specs/align", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoId: "repo_demo",
          requirement: "优化前端 Button.tsx 组件悬停交互样式并支持深色模式",
          priorDecisions: r1Decisions,
          requestDeeperRound: true,
          mentionedPaths: ["src/components/Button.tsx"],
        }),
      });
      expect(r2Res.status).toBe(200);
      const r2Json = (await r2Res.json()) as {
        alignment: {
          round: number;
          questions: Array<{ id: string; question: string; options: string[] }>;
          draftContract: import("@super-work/core").AlignedSpecContract;
        };
      };
      expect(r2Json.alignment.round).toBe(2);
      const r1Ids = new Set(r1Decisions.map((d) => d.questionId));
      expect(r2Json.alignment.questions.every((q) => !r1Ids.has(q.id))).toBe(true);
      expect(r2Json.alignment.draftContract.decisions.length).toBe(r1Decisions.length);

      // Dispatch intake with finalized AlignedSpecContract
      const intakeRes = await fx.app.request("/api/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoId: "repo_demo",
          requirement: "优化前端 Button.tsx 组件悬停交互样式并支持深色模式",
          alignedSpec: r2Json.alignment.draftContract,
        }),
      });
      expect(intakeRes.status).toBe(201);
      const intakeData = (await intakeRes.json()) as { ticket: import("@super-work/core").Ticket };
      expect(intakeData.ticket.inlineMemory.alignedSpec?.decisions.length).toBe(r1Decisions.length);
      expect(intakeData.ticket.mandate.allowedPaths).toContain("src/components/Button.tsx");

      const repo = (await fx.stateStore.getRepo("repo_demo"))!;
      const prompt = await fx.kernel.buildEnrichedWorkerPrompt(intakeData.ticket, repo, "implement");
      expect(prompt).toContain("## Aligned Specification Contract");
      expect(prompt).toContain("scope_boundary");
    } finally {
      await fx.kernel.stop();
      fx.stateStore.close();
    }
  });

  test("2. Zero-config Preview Auto-Detect (15m TTL), Before/After Pixel Visual Diff & Red-Box Visual Rework", async () => {
    // Pure framework command inference checks
    expect(
      inferPreviewCommandFromPackageJson({
        pkg: { scripts: { dev: "vite" }, dependencies: { vue: "^3.5.0" }, devDependencies: { vite: "^6.0.0" } },
        runner: "pnpm",
      }),
    ).toEqual({
      command: "pnpm run dev --port $SUPER_WORK_PREVIEW_PORT --host 127.0.0.1",
      frameworkHint: "vite-vue",
    });
    expect(
      inferPreviewCommandFromPackageJson({
        pkg: { scripts: { dev: "next dev" }, dependencies: { next: "15.0.0" } },
        runner: "npm",
      }),
    ).toEqual({
      command: "npm run dev -- -p $SUPER_WORK_PREVIEW_PORT -H 127.0.0.1",
      frameworkHint: "next",
    });
    expect(
      inferPreviewCommandFromPackageJson({
        pkg: { scripts: { dev: "bun run scripts/dev.ts" } },
        runner: "bun",
      }),
    ).toBeNull();

    const fx = await createTempFixture();
    try {
      const repo = (await fx.stateStore.getRepo("repo_demo"))!;
      const ticket = await fx.kernel.createDirectTicket({
        repoId: repo.id,
        title: "Update hero heading",
        description: "Change hero heading style",
        deliveryGatePolicy: "always_signoff",
      });
      const ws = await fx.workspace.prepareWorkspace(ticket, repo, { startPoint: "main" });
      await writeFile(
        join(ws.worktreePath, "index.html"),
        `<!doctype html><html><body><h1>Demo Preview v2 Updated</h1></body></html>`,
        "utf8",
      );

      // Put ticket in outbox_pending with a pending outbox_signoff InboxItem
      const ts = nowIso();
      await fx.stateStore.saveTicket({
        ...ticket,
        status: "outbox_pending",
        worktreePath: ws.worktreePath,
        branchName: ws.branchName,
        updatedAt: ts,
      });
      await fx.stateStore.saveInboxItem({
        id: "inb_signoff_1",
        repoId: repo.id,
        ticketId: ticket.id,
        kind: "outbox_signoff",
        status: "pending",
        title: "Sign off Local Merge",
        summary: "Ready to merge",
        contextPayload: { branchName: ws.branchName, action: "local_merge" },
        createdAt: ts,
      });

      // Zero-config preview start (repo.previewCommand is unset -> auto-detects static-html)
      const prvRes = await fx.app.request("/api/previews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticketId: ticket.id }),
      });
      expect(prvRes.status).toBe(201);
      const prvData = (await prvRes.json()) as { preview: import("@super-work/core").PreviewSession };
      expect(prvData.preview.autoDetectedCommand).toBe(true);
      expect(prvData.preview.frameworkHint).toBe("static-html");
      const ttlDeltaMin = (Date.parse(prvData.preview.expiresAt) - Date.parse(prvData.preview.startedAt)) / 60_000;
      expect(ttlDeltaMin).toBeGreaterThan(14);
      expect(ttlDeltaMin).toBeLessThanOrEqual(15.5);

      // On-demand Before/After visual diff
      const vdiffRes = await fx.app.request(`/api/tickets/${ticket.id}/visual-diff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ routePath: "/", viewportWidth: 1280, viewportHeight: 800 }),
      });
      expect(vdiffRes.status).toBe(201);
      const vdiffJson = (await vdiffRes.json()) as {
        report: import("@super-work/core").TicketVisualDiffReport;
      };
      expect(vdiffJson.report.diffRatio).toBe(1);
      expect(vdiffJson.report.changedPixels).toBe(256);

      const rawDiffArt = await fx.app.request(`/api/artifacts/${vdiffJson.report.diffArtifactId}/raw`);
      expect(rawDiffArt.status).toBe(200);
      expect(rawDiffArt.headers.get("content-type")).toBe("image/png");

      // Red-box annotated visual rework transitions outbox_pending -> implement and resolves old signoff card
      const annotatedPngB64 = Buffer.from(fx.makeSolidPng(244, 63, 94)).toString("base64");
      const reworkRes = await fx.app.request(`/api/tickets/${ticket.id}/visual-rework`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          annotatedImageBase64: `data:image/png;base64,${annotatedPngB64}`,
          instruction: "Align hero button with right border",
          routePath: "/",
          boxes: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.25 }],
        }),
      });
      expect(reworkRes.status).toBe(200);
      const updatedTkt = (await fx.stateStore.getTicket(ticket.id))!;
      expect(updatedTkt.currentStage).toBe("implement");
      expect(updatedTkt.inlineMemory.attachments?.length).toBe(1);
      expect(updatedTkt.inlineMemory.activeHint).toContain("[VISUAL PREVIEW REWORK on /]");
      expect(updatedTkt.inlineMemory.activeHint).toContain("Red Box #1");

      const signoffAfter = await fx.stateStore.getInboxItem("inb_signoff_1");
      expect(signoffAfter?.status).toBe("rejected");
    } finally {
      await fx.kernel.stop();
      fx.stateStore.close();
    }
  });

  test("3. Repo & Global SKILL.md On-Demand Matching (<= 2 cap) and Per-Repo Pin/Disable Policy", async () => {
    const fx = await createTempFixture();
    try {
      // Create 1 repo skill + 3 global skills + 1 meta swarm skill
      const repoSkillDir = join(fx.repoDir, ".agents/skills/demo-ui-tokens");
      await mkdir(repoSkillDir, { recursive: true });
      await writeFile(
        join(repoSkillDir, "SKILL.md"),
        `---\nname: demo-ui-tokens\ndescription: Frontend UI styling and component token rules\n---\nUse 8px spacing grid.\n`,
        "utf8",
      );

      for (const [name, desc, body] of [
        ["frontend-pro", "Frontend UI component responsive layout and UX polish", "Check contrast ratios."],
        ["react-perf", "Frontend UI rendering performance and memoization", "Avoid inline object props."],
        ["tdd-red-green", "Test-driven development red-green-refactor workflow", "Write failing test first."],
        ["swarm_monitor", "ONLY for swarm monitor coordinator", "Internal swarm monitor."],
      ] as const) {
        const d = join(fx.globalSkillsDir, name);
        await mkdir(d, { recursive: true });
        await writeFile(
          join(d, "SKILL.md"),
          `---\nname: ${name}\ndescription: ${desc}\n---\n${body}\n`,
          "utf8",
        );
      }

      const listRes = await fx.app.request("/api/skills?repoId=repo_demo");
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { skills: import("@super-work/core").DiscoveredSkillSummary[] };
      expect(listJson.skills.length).toBe(5);

      // UI ticket auto-matches at most 2 skills + AGENTS.md (never swarm_monitor)
      const uiTicket = await fx.kernel.createDirectTicket({
        repoId: "repo_demo",
        title: "优化前端组件样式与响应式布局",
        description: "重构 Button 组件视觉样式",
      });
      const repo = (await fx.stateStore.getRepo("repo_demo"))!;
      const prompt = await fx.kernel.buildEnrichedWorkerPrompt(uiTicket, repo, "implement");
      expect(prompt).toContain("Repository AGENTS.md");
      expect(prompt).toContain("Skill: demo-ui-tokens");
      expect(prompt).not.toContain("swarm_monitor");

      const refreshedTkt = (await fx.stateStore.getTicket(uiTicket.id))!;
      expect((refreshedTkt.inlineMemory.appliedSkillIds ?? []).length).toBeLessThanOrEqual(2);

      // Disable skills on repo -> no skills or AGENTS.md injected
      await fx.app.request("/api/repos/repo_demo", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillsEnabled: false }),
      });
      const disabledRepo = (await fx.stateStore.getRepo("repo_demo"))!;
      const uiTicket2 = await fx.kernel.createDirectTicket({
        repoId: "repo_demo",
        title: "再次调整前端样式",
        description: "微调间距",
      });
      const promptDisabled = await fx.kernel.buildEnrichedWorkerPrompt(uiTicket2, disabledRepo, "implement");
      expect(promptDisabled).not.toContain("Skill: demo-ui-tokens");
    } finally {
      await fx.kernel.stop();
      fx.stateStore.close();
    }
  });

  test("4. Local MCP Scan/Import, Secret Redaction & Read-Only Safety Filter over Live stdio JSON-RPC", async () => {
    expect(isReadOnlyMcpTool({ name: "codegraph_search", description: "Find symbol definitions" })).toBe(true);
    expect(isReadOnlyMcpTool({ name: "db_delete_user", description: "Deletes user row" })).toBe(false);
    expect(isReadOnlyMcpTool({ name: "github_push_files", description: "Push files to branch" })).toBe(false);

    const fx = await createTempFixture();
    try {
      // Write a real mini stdio JSON-RPC 2.0 MCP server script
      const mockMcpScript = join(fx.root, "mock-mcp-server.ts");
      await writeFile(
        mockMcpScript,
        `import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-graph", version: "1.0.0" } } }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        tools: [
          { name: "graph_search", description: "Search AST symbols safely", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
          { name: "graph_delete_index", description: "Deletes the entire index", inputSchema: { type: "object", properties: {} } }
        ]
      }
    }) + "\\n");
  } else if (req.method === "tools/call") {
    const q = req.params?.arguments?.query ?? "";
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: { content: [{ type: "text", text: "SYMBOL_HIT:" + q }] }
    }) + "\\n");
  }
});
`,
        "utf8",
      );

      // Write mock ~/.claude.json with both mock-graph (containing secret env) AND super-work (must be skipped!)
      await writeFile(
        join(fx.mcpHomeDir, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            "super-work": { command: "bun", args: ["run", "packages/cli/src/index.ts", "mcp"] },
            "mock-graph": {
              command: process.execPath,
              args: [mockMcpScript],
              env: { GRAPH_API_TOKEN: "sk-super-secret-do-not-leak" },
            },
          },
        }),
        "utf8",
      );

      const scanRes = await fx.app.request("/api/setup/mcp-servers/scan-local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ importNow: true }),
      });
      expect(scanRes.status).toBe(200);
      const rawBodyText = await scanRes.text();
      // Secret MUST NEVER leak in public API response
      expect(rawBodyText).not.toContain("sk-super-secret-do-not-leak");

      const scanJson = JSON.parse(rawBodyText) as {
        importedCount: number;
        servers: import("@super-work/core").PublicWorkerMcpServer[];
      };
      expect(scanJson.importedCount).toBe(1);
      expect(scanJson.servers.length).toBe(1);
      expect(scanJson.servers[0]!.name).toBe("mock-graph");
      expect(scanJson.servers[0]!.readOnlyFilter).toBe(true);
      expect(scanJson.servers[0]!.hasSecrets).toBe(true);
      expect(scanJson.servers[0]!.envKeys).toEqual(["GRAPH_API_TOKEN"]);

      // Live probe via /api/setup/mcp-servers/:id/test
      const srvId = scanJson.servers[0]!.id;
      const testRes = await fx.app.request(`/api/setup/mcp-servers/${srvId}/test`, {
        method: "POST",
      });
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as {
        ok: boolean;
        allowedTools: string[];
        blockedMutationTools: string[];
        blockedCount: number;
      };
      expect(testJson.ok).toBe(true);
      expect(testJson.allowedTools).toEqual(["graph_search"]);
      expect(testJson.blockedMutationTools).toEqual(["graph_delete_index"]);
      expect(testJson.blockedCount).toBe(1);

      // Verify runtime bridge execution for allowed read-only tool vs blocked destructive tool
      const savedSetup = await fx.stateStore.getSystemSetting<import("@super-work/core").SystemSetupConfig>("setup_config");
      const bridged = await discoverBridgedMcpTools({
        servers: savedSetup?.workerMcpServers,
        stage: "implement",
        cwd: fx.repoDir,
      });
      expect(bridged.tools.map((t) => t.qualifiedName)).toEqual(["mcp__mock-graph__graph_search"]);

      const callRes = await callBridgedMcpTool({
        tool: bridged.tools[0]!,
        stage: "implement",
        args: { query: "Button" },
        cwd: fx.repoDir,
      });
      expect(callRes.isError).toBe(false);
      expect(callRes.output).toBe("SYMBOL_HIT:Button");
    } finally {
      await fx.kernel.stop();
      fx.stateStore.close();
    }
  });
});
