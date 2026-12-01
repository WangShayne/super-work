import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUILTIN_CLI_PROFILE_IDS,
  SuperWorkKernel,
  createDefaultMandate,
  estimateAdaptiveTicketBudgetUsd,
  heuristicPlanRequirementIntake,
  nowIso,
} from "@super-work/core";
import {
  CliEnvironmentScanner,
  FsArtifactStore,
  GhOutboxExecutor,
  GitWorktreeProvider,
  HeuristicControlLLM,
  MockWorkerDriver,
  SqliteStateStore,
  buildCustomCliArgs,
  buildMainstreamCliArgs,
  detectRepoInstallCommand,
  extractGitlabRemote,
  runGit,
} from "@super-work/drivers";
import { createServerApp } from "../src/app.ts";

async function createTempGitRepo(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sw-v185-repo-"));
  await runGit(["init", "-b", "main"], dir);
  await runGit(["config", "user.name", "Test User"], dir);
  await runGit(["config", "user.email", "test@example.com"], dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  await runGit(["add", "."], dir);
  await runGit(["commit", "-m", "initial"], dir);
  return dir;
}

describe("v1.8.5 Features: Repo Delete, Starter Context, 11 CLIs, Lean Fast-Track & Private GitLab", () => {
  test("11 mainstream CLIs + Custom CLI args & Cursor vs Grok agent alias guard", async () => {
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_dsh");
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_grok");
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_pi");
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_qwen");
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_aider");
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_goose");
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_kimi");
    expect(BUILTIN_CLI_PROFILE_IDS).toContain("cli_cursor");
    expect(BUILTIN_CLI_PROFILE_IDS.length).toBe(12);

    const turnBase = {
      ticketId: "tkt_1",
      stageRunId: "run_1",
      stage: "implement" as const,
      worktreePath: "/tmp/wt",
      prompt: "Fix bug",
      mandate: createDefaultMandate({ allowedPaths: ["**"] }),
      isResume: false,
      model: "grok-4",
    };

    const grokImpl = buildMainstreamCliArgs("grok", turnBase);
    expect(grokImpl).toEqual([
      "--output-format",
      "streaming-json",
      "--no-plan",
      "--always-approve",
      "-m",
      "grok-4",
      "Fix bug",
    ]);

    const dshImpl = buildMainstreamCliArgs("dsh", turnBase);
    expect(dshImpl).toEqual(["--profile", "headless", "--", "Fix bug"]);
    const dshPatched = buildMainstreamCliArgs("dsh", turnBase, { dshPatchPath: "/tmp/model.yml" });
    expect(dshPatched).toEqual(["--profile", "headless", "--patch", "/tmp/model.yml", "--", "Fix bug"]);

    const piReview = buildMainstreamCliArgs("pi", {
      ...turnBase,
      stage: "review",
      model: "anthropic/claude-sonnet-4-5",
      effort: "high",
      nativeSessionId: "sess_abc",
    });
    expect(piReview).toContain("--print");
    expect(piReview).toContain("--mode");
    expect(piReview).toContain("read,bash");
    expect(piReview).toContain("anthropic/claude-sonnet-4-5:high");
    expect(piReview).toContain("sess_abc");

    const customArgs = buildCustomCliArgs({
      ...turnBase,
      cliArgsTemplate: "--headless --model {model} --cwd {cwd}",
    });
    expect(customArgs).toEqual(["--headless", "--model", "grok-4", "--cwd", "/tmp/wt", "Fix bug"]);

    // Verify Cursor scanner rejects Grok's `agent` binary symlink
    const scanner = new CliEnvironmentScanner({
      which: (bin) => (bin === "agent" ? "/Users/test/.local/bin/agent" : bin === "grok" ? "/Users/test/.local/bin/grok" : null),
      runCmd: async (cmd) => ({
        exitCode: 0,
        stdout: cmd[0]?.includes("agent") || cmd[0]?.includes("grok") ? "grok 1.0.88" : "1.0.0",
        stderr: "",
      }),
    });
    const report = await scanner.scanAll();
    const grokTool = report.tools.find((t) => t.id === "grok");
    const cursorTool = report.tools.find((t) => t.id === "cursor");
    expect(grokTool?.installed).toBe(true);
    expect(cursorTool?.installed).toBe(false);
  });

  test("lean fast-track routing, adaptive budget & lockfile install detection", async () => {
    const repoCfg = {
      id: "repo_1",
      name: "demo",
      rootPath: "/tmp/demo",
      baseBranch: "main",
      mode: "auto" as const,
      defaultTemplate: "standard" as const,
      preferredImplementEngine: "claude" as const,
      preferredReviewEngine: "codex" as const,
      sensitivePaths: ["packages/core/src/kernel/**"],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };

    const normalFeature = heuristicPlanRequirementIntake({
      repo: repoCfg,
      requirement: "Add canvas stroke export option in packages/web/src/SignaturePad.tsx",
      defaultTemplate: "standard",
    });
    expect(normalFeature.singleSpec?.template).toBe("lean");

    const tinyDoc = heuristicPlanRequirementIntake({
      repo: repoCfg,
      requirement: "Fix typo in docs/guide.md",
      defaultTemplate: "standard",
    });
    expect(tinyDoc.singleSpec?.template).toBe("fast");

    const sensitiveEdit = heuristicPlanRequirementIntake({
      repo: repoCfg,
      requirement: "Adjust scheduler lock in packages/core/src/kernel/stage-runner.ts",
      defaultTemplate: "standard",
    });
    expect(sensitiveEdit.singleSpec?.template).toBe("standard");

    expect(estimateAdaptiveTicketBudgetUsd(["packages/web/**"], "lean")).toBe(4.0);
    expect(
      estimateAdaptiveTicketBudgetUsd(["packages/web/**", "packages/server/**"], "lean"),
    ).toBe(6.0);

    const tmpNpmDir = await mkdtemp(join(tmpdir(), "sw-npm-detect-"));
    try {
      await writeFile(join(tmpNpmDir, "package-lock.json"), "{}", "utf8");
      const cmds = detectRepoInstallCommand(tmpNpmDir, () => "/usr/local/bin/npm");
      expect(cmds[0]?.slice(0, 2)).toEqual(["npm", "ci"]);
    } finally {
      await rm(tmpNpmDir, { recursive: true, force: true });
    }
  });

  test("starter-context, private GitLab connections/webhook & safe DELETE /api/repos/:id", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "sw-v185-data-"));
    const hostRepoDir = await createTempGitRepo({
      "package.json": JSON.stringify({ name: "host-app", version: "1.8.4", scripts: { test: "bun test" } }),
      "src/host.ts": "export const host = true;\n",
    });
    const extRepoDir = await createTempGitRepo({
      "package.json": JSON.stringify({
        name: "vue-sig-demo",
        version: "2.7.0",
        dependencies: { vue: "^2.7.0" },
        scripts: { test: "npm run build && node --test", build: "webpack" },
      }),
      "src/components/vueSignature.vue": "<template><canvas /></template>\n",
      "test/component.test.js": "console.log('ok');\n",
    });

    const stateStore = new SqliteStateStore(join(dataDir, "test.db"));
    const artifactStore = new FsArtifactStore(join(dataDir, "artifacts"));
    const workspace = new GitWorktreeProvider(join(dataDir, "worktrees"));
    const kernel = new SuperWorkKernel({
      stateStore,
      artifactStore,
      workspace,
      llm: new HeuristicControlLLM(),
      drivers: [new MockWorkerDriver()],
      outboxExecutor: new GhOutboxExecutor(workspace),
      selfHostRunner: {
        selfRepoRoot: hostRepoDir,
        verifyBuildAndCanaryBoot: async () => ({ ok: true, buildOk: true, durationMs: 1, summary: "ok" }),
        triggerProcessReload: async () => {},
      },
      dataDir,
    });
    const app = createServerApp({ kernel, stateStore, artifactStore });

    try {
      // 1. Register host & external GitLab repo
      const ts = nowIso();
      await stateStore.upsertRepo({
        id: "repo_host",
        name: "host-app",
        rootPath: hostRepoDir,
        baseBranch: "main",
        mode: "auto",
        defaultTemplate: "standard",
        preferredImplementEngine: "mock",
        preferredReviewEngine: "mock",
        createdAt: ts,
        updatedAt: ts,
      });
      await stateStore.upsertRepo({
        id: "repo_ext",
        name: "vue-sig-demo",
        rootPath: extRepoDir,
        baseBranch: "main",
        mode: "auto",
        gitlabProjectPath: "frontend/libs/vue-sig-demo",
        gitlabHostUrl: "https://gitlab.company.internal",
        defaultTemplate: "standard",
        preferredImplementEngine: "mock",
        preferredReviewEngine: "mock",
        verificationCommands: ["npm run test", "npm run build"],
        createdAt: ts,
        updatedAt: ts,
      });

      // 2. Starter context inspects real version + files
      const ctxRes = await app.request("/api/repos/repo_ext/starter-context");
      expect(ctxRes.status).toBe(200);
      const ctxJson = (await ctxRes.json()) as {
        context: {
          currentVersion: string;
          nextPatchVersion: string;
          samplePaths: string[];
          examples: Array<{ category: string; promptZh: string }>;
        };
      };
      expect(ctxJson.context.currentVersion).toBe("2.7.0");
      expect(ctxJson.context.nextPatchVersion).toBe("2.7.1");
      expect(ctxJson.context.samplePaths).toContain("src/components/vueSignature.vue");
      expect(
        ctxJson.context.examples.some(
          (e) => e.category === "bug" && e.promptZh.includes("src/components/vueSignature.vue"),
        ),
      ).toBe(true);

      // 3. Private GitLab connection masking + multi-level subgroup URL extraction + Webhook
      const glExtracted = extractGitlabRemote(
        "git@gitlab.company.internal:frontend/libs/vue-sig-demo.git",
        ["https://gitlab.company.internal"],
      );
      expect(glExtracted).toEqual({
        hostUrl: "https://gitlab.company.internal",
        projectPath: "frontend/libs/vue-sig-demo",
      });

      const cfgRes = await app.request("/api/setup/configure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          syncRepos: false,
          gitlabConnections: [
            {
              name: "Internal GitLab",
              hostUrl: "https://gitlab.company.internal/",
              accessToken: "glpat-secret-token-9999",
              insecureTls: true,
            },
          ],
          notifications: {
            gitlabWebhookSecret: "gl-hook-sec",
          },
        }),
      });
      expect(cfgRes.status).toBe(200);
      const cfgBody = (await cfgRes.json()) as {
        config: {
          gitlabConnections: Array<{
            name: string;
            hostUrl: string;
            hasAccessToken: boolean;
            maskedAccessToken?: string;
            accessToken?: string;
            insecureTls?: boolean;
          }>;
        };
      };
      expect(cfgBody.config.gitlabConnections[0]?.hostUrl).toBe("https://gitlab.company.internal");
      expect(cfgBody.config.gitlabConnections[0]?.hasAccessToken).toBe(true);
      expect(cfgBody.config.gitlabConnections[0]?.accessToken).toBeUndefined();
      expect(cfgBody.config.gitlabConnections[0]?.maskedAccessToken).toContain("****");
      expect(cfgBody.config.gitlabConnections[0]?.insecureTls).toBe(true);

      // Unauthorized webhook rejected
      const badHook = await app.request("/api/webhooks/gitlab", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Gitlab-Token": "wrong" },
        body: JSON.stringify({ object_kind: "issue" }),
      });
      expect(badHook.status).toBe(401);

      // Valid GitLab Issue Hook creates ticket linked to issue iid
      const goodHook = await app.request("/api/webhooks/gitlab", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Gitlab-Token": "gl-hook-sec",
          "X-Gitlab-Event": "Issue Hook",
        },
        body: JSON.stringify({
          object_kind: "issue",
          project: { path_with_namespace: "frontend/libs/vue-sig-demo", name: "vue-sig-demo" },
          user: { username: "alice" },
          object_attributes: {
            iid: 42,
            action: "open",
            title: "Support stroke color prop",
            description: "Please add strokeColor prop to vueSignature.vue",
            updated_at: "2026-11-30T00:00:00Z",
          },
        }),
      });
      expect(goodHook.status).toBe(202);
      const extTickets = await stateStore.listTickets({ repoId: "repo_ext" });
      expect(extTickets.length).toBe(1);
      expect(extTickets[0]?.githubIssueNumber).toBe(42);

      // 4. Safe Repository Deletion guards
      // 4a. Host self-hosting repo blocks deleteDiskFiles
      const selfDelBlocked = await app.request("/api/repos/repo_host", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deleteDiskFiles: true, confirmRepoName: "host-app" }),
      });
      expect(selfDelBlocked.status).toBe(400);
      expect(existsSync(hostRepoDir)).toBe(true);

      // 4b. Mismatched confirmRepoName blocks deleteDiskFiles
      const mismatchDel = await app.request("/api/repos/repo_ext", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deleteDiskFiles: true, confirmRepoName: "wrong-name" }),
      });
      expect(mismatchDel.status).toBe(400);
      expect(existsSync(extRepoDir)).toBe(true);

      // 4c. Default unlink deletes DB records while keeping source directory intact
      const unlinkRes = await app.request("/api/repos/repo_ext", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deleteDiskFiles: false }),
      });
      expect(unlinkRes.status).toBe(200);
      expect(await stateStore.getRepo("repo_ext")).toBeNull();
      expect((await stateStore.listTickets({ repoId: "repo_ext" })).length).toBe(0);
      expect(existsSync(extRepoDir)).toBe(true);
    } finally {
      await kernel.stop();
      stateStore.close();
      await rm(dataDir, { recursive: true, force: true });
      await rm(hostRepoDir, { recursive: true, force: true });
      await rm(extRepoDir, { recursive: true, force: true });
    }
  });
});
