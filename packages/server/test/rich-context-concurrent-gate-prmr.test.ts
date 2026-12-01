import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SuperWorkKernel,
  buildModelEmpiricalLeaderboard,
  extractMentionedPaths,
  hasExplicitSuperWorkMention,
  isVisionCapableProfile,
  nowIso,
  rankAutoPoolProfiles,
  resolveStageModelSelection,
  type ModelProfile,
  type RepoConfig,
  type SystemSetupConfig,
  type WorkerDriver,
  type WorkerStreamEvent,
  type WorkerTurnInput,
} from "@super-work/core";
import {
  FsArtifactStore,
  GitWorktreeProvider,
  HeuristicControlLLM,
  MutableControlPlaneLLM,
  SqliteStateStore,
  buildCodexCliArgs,
  getRepoWarmWorktreePath,
  parseExternalContextUrl,
  runGit,
} from "@super-work/drivers";
import { createServerApp } from "../src/app.ts";

// Minimal valid 1x1 PNG
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function createTempGitRepo(rootDir: string): Promise<void> {
  await mkdir(join(rootDir, "src"), { recursive: true });
  await writeFile(join(rootDir, "src/index.ts"), "export const v = 1;\n", "utf8");
  await writeFile(join(rootDir, ".env"), "SECRET=123\n", "utf8");
  await runGit(["init", "-b", "main"], rootDir);
  await runGit(["config", "user.name", "Test"], rootDir);
  await runGit(["config", "user.email", "test@example.com"], rootDir);
  await runGit(["add", "src/index.ts"], rootDir);
  await runGit(["commit", "-m", "chore: initial"], rootDir);
}

describe("v1.9.0 Features — Rich Context, Concurrent Verify+Review, Per-Repo Allowlist & PR/MR Follow-up", () => {
  test("1. Rich context: screenshot upload/stream, @file search, external link parser & prompt/mandate wiring", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "sw-v190-ctx-"));
    const repoDir = join(tmp, "repo");
    const dataDir = join(tmp, "data");
    await createTempGitRepo(repoDir);
    await mkdir(dataDir, { recursive: true });

    const stateStore = new SqliteStateStore(join(dataDir, "super-work.db"));
    const artifactStore = new FsArtifactStore(join(dataDir, "artifacts"));
    const workspace = new GitWorktreeProvider(join(dataDir, "worktrees"));
    const llm = new MutableControlPlaneLLM(new HeuristicControlLLM());
    const kernel = new SuperWorkKernel({
      stateStore,
      artifactStore,
      workspace,
      llm,
      drivers: [],
      outboxExecutor: { execute: async () => ({ mode: "noop" }) },
      dataDir,
    });
    const app = createServerApp({ kernel, stateStore, artifactStore, mutableLlm: llm });

    try {
      const createRepoRes = await app.request("/api/repos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "ctx-demo",
          rootPath: repoDir,
          baseBranch: "main",
          autonomyPreset: "smart",
        }),
      });
      expect(createRepoRes.status).toBe(201);
      const { repo } = (await createRepoRes.json()) as { repo: RepoConfig };

      // 1a. @file fuzzy search finds src/index.ts and excludes .env
      const filesRes = await app.request(`/api/repos/${repo.id}/files?q=index`);
      expect(filesRes.status).toBe(200);
      const { files } = (await filesRes.json()) as { files: Array<{ path: string }> };
      expect(files.some((f) => f.path === "src/index.ts")).toBe(true);
      expect(files.some((f) => f.path.includes(".env"))).toBe(false);

      // 1b. Upload & stream screenshot attachment
      const uploadRes = await app.request("/api/context/attachments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: "ui-bug.png",
          mimeType: "image/png",
          dataBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
        }),
      });
      expect(uploadRes.status).toBe(201);
      const { attachment } = (await uploadRes.json()) as {
        attachment: { id: string; storagePath: string; mimeType: string };
      };
      expect(attachment.id.startsWith("img_")).toBe(true);

      const streamRes = await app.request(`/api/context/attachments/${attachment.id}`);
      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get("Content-Type")).toBe("image/png");

      // 1c. Intake with @mention + attachment + resolved link
      const intakeRes = await app.request("/api/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoId: repo.id,
          requirement: "Fix button alignment in @src/index.ts scope:docs/**",
          attachments: [attachment],
          resolvedLinks: [
            {
              url: "https://gitlab.internal.co/team/sub/ui/-/merge_requests/19",
              provider: "gitlab",
              kind: "mr",
              repoPath: "team/sub/ui",
              number: 19,
              title: "Fix mobile header",
              state: "opened",
              bodyExcerpt: "Header overflows on 375px width",
              resolvedAt: nowIso(),
            },
          ],
        }),
      });
      expect(intakeRes.status).toBe(201);
      const intakeBody = (await intakeRes.json()) as { ticket: { id: string; mandate: { allowedPaths: string[] } } };
      // @src/index.ts is unioned into allowedPaths even alongside explicit scope:docs/**
      expect(intakeBody.ticket.mandate.allowedPaths).toContain("src/index.ts");

      const savedTicket = await stateStore.getTicket(intakeBody.ticket.id);
      expect(savedTicket?.inlineMemory.attachments?.length).toBe(1);
      expect(savedTicket?.inlineMemory.resolvedLinks?.length).toBe(1);
      expect(savedTicket?.inlineMemory.mentionedPaths).toContain("src/index.ts");

      const prompt = kernel.memory.buildWorkerPromptContext(savedTicket!, "implement", []);
      expect(prompt).toContain("Pinned Repository Files (@mentions)");
      expect(prompt).toContain("Linked Issue / PR / MR Context");
      expect(prompt).toContain("Attached Screenshots & Visual Context");

      // 1d. URL parser + Codex --image arg + Vision capability detection
      expect(parseExternalContextUrl("https://github.com/org/app/pull/88")?.kind).toBe("pr");
      expect(
        parseExternalContextUrl("https://gitlab.corp.local/dept/sub/proj/-/merge_requests/12"),
      ).toMatchObject({ provider: "gitlab", kind: "mr", repoPath: "dept/sub/proj", number: 12 });
      expect(extractMentionedPaths("Check @src/index.ts and @super-work and user@example.com")).toEqual([
        "src/index.ts",
      ]);

      const codexArgs = buildCodexCliArgs({
        ticketId: "t1",
        stageRunId: "r1",
        stage: "implement",
        worktreePath: repoDir,
        prompt: "fix",
        mandate: savedTicket!.mandate,
        isResume: false,
        imagePaths: [attachment.storagePath],
      });
      expect(codexArgs).toContain("--image");
      expect(codexArgs).toContain(attachment.storagePath);

      expect(isVisionCapableProfile({ kind: "cli", cliEngine: "claude" })).toBe(true);
      expect(isVisionCapableProfile({ kind: "cli", cliEngine: "dsh" })).toBe(false);
      expect(isVisionCapableProfile({ kind: "api", apiProtocol: "deepseek", model: "deepseek-chat" })).toBe(false);
      expect(isVisionCapableProfile({ kind: "api", apiProtocol: "openai", model: "gpt-4o" })).toBe(true);
    } finally {
      await kernel.stop();
      stateStore.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test("2. Speedup: Warm Worktree Pool claim (<100ms) + Concurrent Gate & Blind Review direct rebase promotion & fast-fail abort", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "sw-v190-speed-"));
    const repoDir = join(tmp, "repo");
    const dataDir = join(tmp, "data");
    await createTempGitRepo(repoDir);
    await mkdir(dataDir, { recursive: true });

    const stateStore = new SqliteStateStore(join(dataDir, "super-work.db"));
    const artifactStore = new FsArtifactStore(join(dataDir, "artifacts"));
    const workspace = new GitWorktreeProvider(join(dataDir, "worktrees"));

    let reviewAborted = false;
    let reviewSlowMode = false;
    let implSeq = 1;

    const claudeDriver: WorkerDriver = {
      engine: "claude",
      isAvailable: async () => true,
      async *runTurn(input: WorkerTurnInput): AsyncGenerator<WorkerStreamEvent> {
        if (input.stage === "implement") {
          implSeq += 1;
          await writeFile(join(input.worktreePath, "src/index.ts"), `export const v = ${implSeq};\n`, "utf8");
          yield {
            type: "completed",
            summary: `Updated v to ${implSeq}`,
            costUsd: 0.02,
            timestamp: nowIso(),
          };
        }
      },
    };

    const geminiReviewDriver: WorkerDriver = {
      engine: "gemini",
      isAvailable: async () => true,
      async *runTurn(_input: WorkerTurnInput, signal: AbortSignal): AsyncGenerator<WorkerStreamEvent> {
        if (reviewSlowMode) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 5_000);
            signal.addEventListener(
              "abort",
              () => {
                reviewAborted = true;
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
          if (signal.aborted) return;
        }
        yield {
          type: "completed",
          summary: "LGTM — approved",
          costUsd: 0.01,
          structuredOutput: { approved: true, reviewFindings: [] },
          timestamp: nowIso(),
        };
      },
    };

    const kernel = new SuperWorkKernel({
      stateStore,
      artifactStore,
      workspace,
      llm: new HeuristicControlLLM(),
      drivers: [claudeDriver, geminiReviewDriver],
      outboxExecutor: {
        execute: async (_entry, repo, ticket) => {
          const merged = await workspace.mergeBranchToBase({
            rootRepoPath: repo.rootPath,
            baseBranch: repo.baseBranch,
            branchName: ticket.branchName!,
            worktreePath: ticket.worktreePath,
            commitMessage: `Merge ${ticket.id}`,
            deleteBranch: true,
            noFf: true,
          });
          return { mode: "local_merged", commitSha: merged.commitSha };
        },
      },
      dataDir,
    });

    try {
      const ts = nowIso();
      const repo: RepoConfig = {
        id: "repo_speed",
        name: "speed-repo",
        rootPath: repoDir,
        baseBranch: "main",
        mode: "auto",
        autonomyPreset: "autonomous",
        defaultTemplate: "lean",
        deliveryGatePolicy: "always_auto",
        preferredImplementEngine: "claude",
        preferredReviewEngine: "gemini",
        defaultDeliveryChannel: "local_merge",
        verificationCommands: ["test -f src/index.ts"],
        createdAt: ts,
        updatedAt: ts,
      };
      await stateStore.upsertRepo(repo);

      // 2a. Pre-warm idle worktree and verify fast claim
      const warmed = await workspace.warmWorkspace(repo);
      expect(warmed?.worktreePath).toBe(getRepoWarmWorktreePath(join(dataDir, "worktrees"), repo.id));
      expect(existsSync(warmed!.worktreePath)).toBe(true);

      // 2b. Dispatch lean ticket -> implement runs concurrent gate + review -> jumps straight to rebase -> delivered!
      const tkt = await kernel.createDirectTicket({
        repoId: repo.id,
        title: "Bump v",
        description: "Update v to 2 in src/index.ts",
        template: "lean",
      });
      await kernel.runUntilIdle();
      await kernel.flushOutbox();

      const finished = await stateStore.getTicket(tkt.id);
      expect(finished?.status).toBe("delivered");
      const runs = await stateStore.listStageRuns(tkt.id);
      expect(runs.some((r) => r.stage === "implement" && r.status === "completed")).toBe(true);
      expect(runs.some((r) => r.stage === "review" && r.status === "completed")).toBe(true);
      expect(runs.some((r) => r.stage === "rebase" && r.status === "completed")).toBe(true);

      // 2c. Fast gate failure short-circuits in-flight blind review (<1s instead of waiting 5s)
      await stateStore.upsertRepo({
        ...repo,
        verificationCommands: ["false"],
        updatedAt: nowIso(),
      });
      reviewSlowMode = true;
      const failTkt = await kernel.createDirectTicket({
        repoId: repo.id,
        title: "Broken compile",
        description: "Trigger fast gate failure",
        template: "lean",
      });
      // Single stage run executes implement + failing gate + aborts slow 5s review in ~350ms
      const startedMs = Date.now();
      await kernel.tick();
      while ((await stateStore.listStageRuns(failTkt.id)).every((r) => r.status === "running")) {
        await new Promise((r) => setTimeout(r, 40));
      }
      const elapsedMs = Date.now() - startedMs;
      expect(reviewAborted).toBe(true);
      expect(elapsedMs).toBeLessThan(2500);
      const failRuns = await stateStore.listStageRuns(failTkt.id);
      expect(failRuns.some((r) => r.stage === "review" && r.status === "aborted")).toBe(true);
    } finally {
      await kernel.stop();
      stateStore.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test("3. Per-repo model policy, strict compliance allowlist lock & empirical leaderboard ranking", async () => {
    const profiles: ModelProfile[] = [
      {
        id: "cli_claude",
        name: "Claude Code",
        kind: "cli",
        cliEngine: "claude",
        workerAutoPool: true,
        enabled: true,
      },
      {
        id: "api_internal",
        name: "Internal GitLab LLM",
        kind: "api",
        apiProtocol: "openai",
        baseUrl: "http://localhost:11434/v1",
        model: "qwen2.5-coder",
        workerAutoPool: true,
        enabled: true,
      },
    ];
    const setupConfig: SystemSetupConfig = {
      initialized: true,
      llmPreset: "heuristic",
      llmBaseUrl: "",
      llmModel: "",
      preferredImplementEngine: "claude",
      preferredReviewEngine: "claude",
      implementModelId: "cli_claude",
      reviewModelId: "cli_claude",
      modelProfiles: profiles,
      updatedAt: nowIso(),
    };

    // 3a. Strict allowlist blocks fallback to public CLI when internal API is unavailable
    const blocked = resolveStageModelSelection({
      stage: "implement",
      ticket: { activeModelId: undefined, preferredModelId: "cli_claude", failedEngines: [] },
      repo: {
        implementModelId: undefined,
        reviewModelId: undefined,
        enforceModelAllowlist: true,
        allowedModelIds: ["api_internal"],
      },
      setupConfig,
      availableEngines: ["claude"], // 'api' unavailable -> must block rather than leak to 'claude'
    });
    expect(blocked.blockedByAllowlist).toBe(true);
    expect(blocked.profile).toBeUndefined();

    // When 'api' IS available, allowlist selects api_internal even though global default is cli_claude
    const permitted = resolveStageModelSelection({
      stage: "implement",
      ticket: { activeModelId: undefined, preferredModelId: undefined, failedEngines: [] },
      repo: {
        implementModelId: undefined,
        reviewModelId: undefined,
        enforceModelAllowlist: true,
        allowedModelIds: ["api_internal"],
      },
      setupConfig,
      availableEngines: ["claude", "api"],
    });
    expect(permitted.blockedByAllowlist).toBeUndefined();
    expect(permitted.profile?.id).toBe("api_internal");

    // 3b. Empirical leaderboard scoring & cold-start protection
    const leaderboard = buildModelEmpiricalLeaderboard({
      profiles,
      stageRuns: [
        // cli_claude: 4 runs, only 1 completed (low score)
        { ticketId: "t1", repoId: "r1", stage: "implement", engine: "claude", modelProfileId: "cli_claude", status: "failed", costUsd: 0.5, startedAt: "2026-11-30T00:00:00Z", completedAt: "2026-11-30T00:05:00Z" },
        { ticketId: "t1", repoId: "r1", stage: "implement", engine: "claude", modelProfileId: "cli_claude", status: "completed", costUsd: 0.5, startedAt: "2026-11-30T00:06:00Z", completedAt: "2026-11-30T00:10:00Z" },
        { ticketId: "t2", repoId: "r1", stage: "implement", engine: "claude", modelProfileId: "cli_claude", status: "failed", costUsd: 0.5, startedAt: "2026-11-30T01:00:00Z", completedAt: "2026-11-30T01:05:00Z" },
        { ticketId: "t3", repoId: "r1", stage: "implement", engine: "claude", modelProfileId: "cli_claude", status: "failed", costUsd: 0.5, startedAt: "2026-11-30T02:00:00Z", completedAt: "2026-11-30T02:05:00Z" },
        // api_internal: 1 fast first-pass run -> coldStart (< 3 runs) protected at 72!
        { ticketId: "t4", repoId: "r1", stage: "implement", engine: "api", modelProfileId: "api_internal", status: "completed", costUsd: 0.01, startedAt: "2026-11-30T03:00:00Z", completedAt: "2026-11-30T03:00:20Z" },
      ],
      tickets: [
        { id: "t1", repoId: "r1", status: "delivered", stageRetries: 1, activeModelId: "cli_claude" },
        { id: "t4", repoId: "r1", status: "delivered", stageRetries: 0, activeModelId: "api_internal" },
      ],
    });
    const internalStat = leaderboard.find((s) => s.profileId === "api_internal")!;
    const claudeStat = leaderboard.find((s) => s.profileId === "cli_claude")!;
    expect(internalStat.coldStart).toBe(true);
    expect(claudeStat.coldStart).toBe(false);
    expect(internalStat.compositeScore).toBeGreaterThan(claudeStat.compositeScore);

    const statsMap = new Map(leaderboard.map((s) => [s.profileId, s]));
    const ranked = rankAutoPoolProfiles(profiles, statsMap);
    expect(ranked[0]?.id).toBe("api_internal");

    // With screenshot attached, vision-capable cli_claude jumps ahead of text-only qwen2.5-coder
    const rankedWithImages = rankAutoPoolProfiles(profiles, statsMap, { hasImages: true });
    expect(rankedWithImages[0]?.id).toBe("cli_claude");
  });

  test("4. GitHub PR & GitLab MR full-duplex follow-up: owned auto-reactivation vs external @super-work boundary", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "sw-v190-prmr-"));
    const repoDir = join(tmp, "repo");
    const dataDir = join(tmp, "data");
    await createTempGitRepo(repoDir);
    await mkdir(dataDir, { recursive: true });

    const stateStore = new SqliteStateStore(join(dataDir, "super-work.db"));
    const artifactStore = new FsArtifactStore(join(dataDir, "artifacts"));
    const workspace = new GitWorktreeProvider(join(dataDir, "worktrees"));
    const kernel = new SuperWorkKernel({
      stateStore,
      artifactStore,
      workspace,
      llm: new HeuristicControlLLM(),
      drivers: [],
      outboxExecutor: { execute: async () => ({ mode: "noop" }) },
      dataDir,
    });
    const app = createServerApp({ kernel, stateStore, artifactStore });

    try {
      const ts = nowIso();
      const repo: RepoConfig = {
        id: "repo_gl",
        name: "gl-service",
        rootPath: repoDir,
        baseBranch: "main",
        mode: "auto",
        githubRepo: "acme/gl-service",
        gitlabProjectPath: "team/sub/gl-service",
        gitlabHostUrl: "https://gitlab.internal.co",
        defaultTemplate: "lean",
        preferredImplementEngine: "claude",
        preferredReviewEngine: "gemini",
        createdAt: ts,
        updatedAt: ts,
      };
      await stateStore.upsertRepo(repo);

      expect(hasExplicitSuperWorkMention("Please fix this edge case")).toBe(false);
      expect(hasExplicitSuperWorkMention("Hey @super-work please guard null input")).toBe(true);

      // 4a. External colleague MR note WITHOUT @super-work -> ignored safely!
      const unmentionedRes = await app.request("/api/webhooks/gitlab", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Gitlab-Event": "Note Hook" },
        body: JSON.stringify({
          object_kind: "note",
          project: { path_with_namespace: "team/sub/gl-service" },
          user: { username: "alice" },
          merge_request: { iid: 55, source_branch: "feat/alice-work", url: "https://gitlab.internal.co/team/sub/gl-service/-/merge_requests/55" },
          object_attributes: {
            id: 901,
            noteable_type: "MergeRequest",
            note: "Looks good, maybe rename this local variable later.",
          },
        }),
      });
      expect(unmentionedRes.status).toBe(202);
      const unmentionedJson = (await unmentionedRes.json()) as { result: { action: string } };
      expect(unmentionedJson.result.action).toBe("ignored_triage");

      // 4b. External colleague MR inline diff note WITH @super-work -> creates takeover ticket pinned to feat/alice-work & MR !55!
      const summonedRes = await app.request("/api/webhooks/gitlab", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Gitlab-Event": "Note Hook" },
        body: JSON.stringify({
          object_kind: "note",
          project: { path_with_namespace: "team/sub/gl-service" },
          user: { username: "alice" },
          merge_request: { iid: 55, source_branch: "feat/alice-work", url: "https://gitlab.internal.co/team/sub/gl-service/-/merge_requests/55" },
          object_attributes: {
            id: 902,
            noteable_type: "MergeRequest",
            note: "@super-work handle empty array on line 14",
            position: { new_path: "src/index.ts", new_line: 14 },
          },
        }),
      });
      expect(summonedRes.status).toBe(202);
      const summonedJson = (await summonedRes.json()) as {
        result: { action: string; ticket: { id: string; branchName: string; prNumber: number } };
      };
      expect(summonedJson.result.action).toBe("queued");
      expect(summonedJson.result.ticket.branchName).toBe("feat/alice-work");
      expect(summonedJson.result.ticket.prNumber).toBe(55);

      // 4c. Mark ticket delivered, then trigger a GitLab CI failure on MR !55 -> auto-reactivates the owned ticket!
      const deliveredTicket = {
        ...(await stateStore.getTicket(summonedJson.result.ticket.id))!,
        status: "delivered" as const,
        updatedAt: nowIso(),
      };
      await stateStore.saveTicket(deliveredTicket);

      const ciFailRes = await app.request("/api/webhooks/gitlab", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Gitlab-Event": "Pipeline Hook" },
        body: JSON.stringify({
          object_kind: "pipeline",
          project: { path_with_namespace: "team/sub/gl-service" },
          merge_request: { iid: 55 },
          object_attributes: {
            id: 777,
            status: "failed",
            ref: "feat/alice-work",
          },
        }),
      });
      expect(ciFailRes.status).toBe(202);
      const ciJson = (await ciFailRes.json()) as {
        result: { action: string; ticket: { status: string; prAutoFollowupCount: number } };
      };
      expect(ciJson.result.action).toBe("routed_to_ticket");
      expect(ciJson.result.ticket.status).toBe("queued");
      expect(ciJson.result.ticket.prAutoFollowupCount).toBe(1);
    } finally {
      await kernel.stop();
      stateStore.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
