import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import {
  SuperWorkKernel,
  createDefaultMandate,
  getFirstStage,
  nowIso,
  type Ticket,
} from "@super-work/core";
import {
  FsArtifactStore,
  GhOutboxExecutor,
  GitWorktreeProvider,
  HeuristicControlLLM,
  SqliteStateStore,
  appendClosesIssue,
  runGit,
} from "../src/index.ts";

const REPO_ID = "repo_v184";

interface Fixture {
  dir: string;
  repoPath: string;
  originPath: string;
  ghLog: string;
  store: SqliteStateStore;
  kernel: SuperWorkKernel;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await runGit(args, cwd);
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

async function commitFile(repoPath: string, rel: string, content: string, msg: string): Promise<void> {
  const abs = join(repoPath, rel);
  await mkdir(join(abs, ".."), { recursive: true });
  await writeFile(abs, content, "utf8");
  await git(repoPath, "add", rel);
  await git(repoPath, "commit", "-m", msg);
}

describe("v1.8.4 close GitHub issues only after remote push", () => {
  const tempDirs: string[] = [];
  const stores: SqliteStateStore[] = [];

  afterEach(async () => {
    for (const s of stores.splice(0)) s.close();
    for (const d of tempDirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function setup(): Promise<Fixture> {
    const dir = await mkdtemp(join(tmpdir(), "sw-v184-"));
    tempDirs.push(dir);
    const originPath = join(dir, "origin.git");
    const repoPath = join(dir, "app");
    await git(dir, "init", "--bare", "-b", "main", originPath);
    await git(dir, "init", "-b", "main", repoPath);
    await git(repoPath, "config", "user.name", "Test User");
    await git(repoPath, "config", "user.email", "test@example.com");
    await commitFile(
      repoPath,
      "package.json",
      `${JSON.stringify({ name: "app", version: "1.8.3" }, null, 2)}\n`,
      "initial commit",
    );
    await git(repoPath, "remote", "add", "origin", originPath);
    await git(repoPath, "push", "-u", "origin", "main");

    // Fake `gh`: records every invocation, always succeeds.
    const ghLog = join(dir, "gh.log");
    const ghBin = join(dir, "fake-gh.sh");
    await writeFile(ghBin, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${ghLog}"\nexit 0\n`, "utf8");
    await chmod(ghBin, 0o755);

    const store = new SqliteStateStore(join(dir, "state.db"));
    stores.push(store);
    const workspace = new GitWorktreeProvider(join(dir, "worktrees"));
    const kernel = new SuperWorkKernel({
      stateStore: store,
      artifactStore: new FsArtifactStore(join(dir, "artifacts")),
      workspace,
      llm: new HeuristicControlLLM(),
      drivers: [],
      outboxExecutor: new GhOutboxExecutor(workspace, ghBin),
      dataDir: dir,
    });
    const ts = nowIso();
    await store.upsertRepo({
      id: REPO_ID,
      name: "app",
      rootPath: repoPath,
      baseBranch: "main",
      githubRepo: "acme/app",
      mode: "auto",
      defaultTemplate: "fast",
      defaultDeliveryChannel: "local_merge",
      preferredImplementEngine: "claude",
      preferredReviewEngine: "claude",
      createdAt: ts,
      updatedAt: ts,
    });
    return { dir, repoPath, originPath, ghLog, store, kernel };
  }

  async function ghCalls(fx: Fixture): Promise<string[]> {
    const raw = await readFile(fx.ghLog, "utf8").catch(() => "");
    return raw.split("\n").filter(Boolean);
  }

  /** Delivered ticket merged into local main; `legacy` drops githubIssueNumber and relies on the source trigger. */
  async function seedDeliveredTicket(
    fx: Fixture,
    opts: { issueNumber: number; legacy?: boolean; reverted?: boolean; file: string },
  ): Promise<Ticket> {
    const ts = nowIso();
    await commitFile(fx.repoPath, opts.file, `${opts.file}\n`, `Merge ticket ${opts.file}`);
    const mergedCommitSha = await git(fx.repoPath, "rev-parse", "HEAD");
    const id = `tkt_${opts.file.replace(/\W/g, "")}`;
    const threadKey = `gh:acme/app:issue:${opts.issueNumber}`;
    await fx.store.saveTrigger({
      id: `trg_${id}`,
      repoId: REPO_ID,
      source: "github_issue",
      threadKey,
      title: `Issue #${opts.issueNumber}`,
      payload: { issueNumber: opts.issueNumber },
      rawText: "fix it",
      createdAt: ts,
    });
    await fx.store.upsertThread({
      id: `thr_${id}`,
      repoId: REPO_ID,
      threadKey,
      metadata: {},
      createdAt: ts,
      updatedAt: ts,
    });
    const ticket: Ticket = {
      id,
      repoId: REPO_ID,
      threadId: `thr_${id}`,
      sourceTriggerId: `trg_${id}`,
      githubIssueNumber: opts.legacy ? undefined : opts.issueNumber,
      title: `Fix #${opts.issueNumber}`,
      description: "fix it",
      status: "delivered",
      template: "standard",
      currentStage: getFirstStage("standard"),
      stageRetries: 0,
      mandate: createDefaultMandate({ allowedPaths: ["**"] }),
      dependsOn: [],
      nativeSessions: {},
      mergedCommitSha,
      revertedAt: opts.reverted ? ts : undefined,
      inlineMemory: { goal: "fix", acceptanceCriteria: [], stageNotes: [], threadUpdates: [] },
      costUsd: 0,
      priority: 1,
      createdAt: ts,
      updatedAt: ts,
    };
    await fx.store.saveTicket(ticket);
    return ticket;
  }

  async function release(fx: Fixture, opts: { pushRemote: boolean; squash?: boolean }): Promise<void> {
    const ms = await fx.kernel.createMilestone({
      repoId: REPO_ID,
      name: "Release 1.8.4",
      targetVersion: "1.8.4",
      requirements: [],
    });
    await fx.kernel.releaseMilestone(ms.id, {
      bumpVersion: true,
      createTag: true,
      pushRemote: opts.pushRemote,
      squashReleaseCommit: opts.squash === true,
      releaseCommitMessage: "feat: release v1.8.4",
    });
  }

  it("(a) local_merge delivery never enqueues close_issue nor links a PR issue", async () => {
    const fx = await setup();
    const t = await seedDeliveredTicket(fx, { issueNumber: 7, file: "a.txt" });
    await fx.store.saveTicket({ ...t, status: "verifying" as Ticket["status"] });
    await (fx.kernel as unknown as { enqueueDeliveryOutbox(t: Ticket): Promise<void> }).enqueueDeliveryOutbox({
      ...t,
      status: "verifying" as Ticket["status"],
    });
    const entries = await fx.store.listOutboxEntries({ repoId: REPO_ID });
    expect(entries.map((e) => e.action)).toEqual(["local_merge"]);
    expect(entries[0]?.payload.githubIssueNumber).toBeUndefined();
    expect((await fx.store.getTicket(t.id))?.githubIssueClosedAt).toBeUndefined();
    expect(await ghCalls(fx)).toEqual([]);
  });

  it("(b) releaseMilestone with pushRemote:false does not close the issue", async () => {
    const fx = await setup();
    const t = await seedDeliveredTicket(fx, { issueNumber: 11, file: "b.txt" });
    await release(fx, { pushRemote: false });
    expect((await fx.store.getTicket(t.id))?.githubIssueClosedAt).toBeUndefined();
    expect(await fx.store.listOutboxEntries({ repoId: REPO_ID })).toHaveLength(0);
    expect(await ghCalls(fx)).toEqual([]);
  });

  it("(c) pushRemote:true closes the issue after push (plain, squash, legacy ticket)", async () => {
    for (const mode of ["plain", "squash", "legacy"] as const) {
      const fx = await setup();
      const t = await seedDeliveredTicket(fx, {
        issueNumber: 21,
        legacy: mode === "legacy",
        file: "c.txt",
      });
      await commitFile(fx.repoPath, "extra.txt", "x\n", "wip extra");
      await release(fx, { pushRemote: true, squash: mode === "squash" });

      const entries = (await fx.store.listOutboxEntries({ repoId: REPO_ID })).filter(
        (e) => e.action === "close_issue",
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]?.status).toBe("sent");
      expect(entries[0]?.idempotencyKey).toBe(`close-issue:${REPO_ID}:21:v1.8.4`);
      expect(String(entries[0]?.payload.body)).toStartWith("[super-work] Resolved and pushed to `origin/main`");
      expect((await fx.store.getTicket(t.id))?.githubIssueClosedAt).toBeDefined();
      const calls = await ghCalls(fx);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toStartWith("issue close 21 --repo acme/app --comment [super-work]");
      // The close only happened because the push really landed on origin.
      expect(await git(fx.originPath, "rev-parse", "refs/heads/main")).toBe(
        await git(fx.repoPath, "rev-parse", "HEAD"),
      );
    }
  });

  it("(d) reverted tickets never close their issue", async () => {
    const fx = await setup();
    const t = await seedDeliveredTicket(fx, { issueNumber: 31, reverted: true, file: "d.txt" });
    await release(fx, { pushRemote: true });
    expect((await fx.store.getTicket(t.id))?.githubIssueClosedAt).toBeUndefined();
    expect(await fx.store.listOutboxEntries({ repoId: REPO_ID })).toHaveLength(0);
    expect(await ghCalls(fx)).toEqual([]);
  });

  it("(e) push_and_create_pr body gets `Closes #N` appended exactly once", () => {
    expect(appendClosesIssue("summary", 42)).toBe("summary\n\nCloses #42");
    expect(appendClosesIssue("summary", undefined)).toBe("summary");
    expect(appendClosesIssue("Fixes #42 already", 42)).toBe("Fixes #42 already");
    expect(appendClosesIssue("resolved #42", 42)).toBe("resolved #42");
    // A different issue number does not suppress the link, nor does #420 match #42.
    expect(appendClosesIssue("closes #420", 42)).toBe("closes #420\n\nCloses #42");
  });

  it("pushRepoBaseBranch pushes to origin and closes linked issues", async () => {
    const fx = await setup();
    const t = await seedDeliveredTicket(fx, { issueNumber: 51, file: "e.txt" });
    const res = await fx.kernel.pushRepoBaseBranch(REPO_ID);
    const head = await git(fx.repoPath, "rev-parse", "HEAD");
    expect(res).toEqual({ pushed: true, commitSha: head, closedIssues: [51] });
    expect(await git(fx.originPath, "rev-parse", "refs/heads/main")).toBe(head);
    expect((await fx.store.getTicket(t.id))?.githubIssueClosedAt).toBeDefined();
  });
});
