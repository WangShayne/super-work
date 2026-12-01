import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import {
  SuperWorkKernel,
  createDefaultMandate,
  getFirstStage,
  nowIso,
  type AutonomyPreset,
  type OutboxEntry,
  type Ticket,
} from "@super-work/core";
import {
  FsArtifactStore,
  GhOutboxExecutor,
  GitWorktreeProvider,
  HeuristicControlLLM,
  SqliteStateStore,
  runGit,
} from "../src/index.ts";

const REPO_ID = "repo_v184_auto";

interface Fixture {
  dir: string;
  repoPath: string;
  originPath: string;
  ghLog: string;
  baseSha: string;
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

describe("v1.8.4 autonomous end-to-end auto release", () => {
  const tempDirs: string[] = [];
  const stores: SqliteStateStore[] = [];

  afterEach(async () => {
    for (const s of stores.splice(0)) s.close();
    for (const d of tempDirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function setup(preset: AutonomyPreset): Promise<Fixture> {
    const dir = await mkdtemp(join(tmpdir(), "sw-v184-auto-"));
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
    const baseSha = await git(repoPath, "rev-parse", "HEAD");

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
      autonomyPreset: preset,
      defaultTemplate: "fast",
      defaultDeliveryChannel: "local_merge",
      preferredImplementEngine: "claude",
      preferredReviewEngine: "claude",
      createdAt: ts,
      updatedAt: ts,
    });
    return { dir, repoPath, originPath, ghLog, baseSha, store, kernel };
  }

  async function ghCalls(fx: Fixture): Promise<string[]> {
    const raw = await readFile(fx.ghLog, "utf8").catch(() => "");
    return raw.split("\n").filter(Boolean);
  }

  /** A ticket linked to GitHub issue `issueNumber`; `queued` tickets are still in flight (no commit yet). */
  async function seedTicket(
    fx: Fixture,
    opts: { issueNumber: number; file: string; status: "queued" | "delivered" },
  ): Promise<Ticket> {
    const ts = nowIso();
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
    let mergedCommitSha: string | undefined;
    if (opts.status === "delivered") {
      await commitFile(fx.repoPath, opts.file, `${opts.file}\n`, `Merge ticket ${opts.file}`);
      mergedCommitSha = await git(fx.repoPath, "rev-parse", "HEAD");
    }
    const ticket: Ticket = {
      id,
      repoId: REPO_ID,
      threadId: `thr_${id}`,
      sourceTriggerId: `trg_${id}`,
      githubIssueNumber: opts.issueNumber,
      title: `scope:packages/core/** #${opts.issueNumber} feat: ${opts.file}`,
      description: "fix it",
      status: opts.status,
      template: "standard",
      currentStage: getFirstStage("standard"),
      stageRetries: 0,
      mandate: createDefaultMandate({ allowedPaths: ["**"] }),
      dependsOn: [],
      nativeSessions: {},
      mergedCommitSha,
      inlineMemory: { goal: "fix", acceptanceCriteria: [], stageNotes: [], threadUpdates: [] },
      costUsd: 0,
      priority: 1,
      createdAt: ts,
      updatedAt: ts,
    };
    await fx.store.saveTicket(ticket);
    return ticket;
  }

  /** Land an in-flight ticket on local main and fire the same hook the merge train fires after `local_merge`. */
  async function land(fx: Fixture, ticket: Ticket, file?: string): Promise<void> {
    let current = (await fx.store.getTicket(ticket.id))!;
    if (file) {
      await commitFile(fx.repoPath, file, `${file}\n`, `Merge ticket ${file}`);
      current = {
        ...current,
        status: "delivered",
        mergedCommitSha: await git(fx.repoPath, "rev-parse", "HEAD"),
        updatedAt: nowIso(),
      };
      await fx.store.saveTicket(current);
    }
    const ts = nowIso();
    const entry: OutboxEntry = {
      id: `obx_${ticket.id}`,
      repoId: REPO_ID,
      ticketId: ticket.id,
      action: "local_merge",
      idempotencyKey: `local-merge:${ticket.id}`,
      payload: {},
      status: "sent",
      attempts: 1,
      nextAttemptAt: ts,
      resultPayload: { commitSha: current.mergedCommitSha },
      createdAt: ts,
      updatedAt: ts,
    };
    const repo = (await fx.store.getRepo(REPO_ID))!;
    await (
      fx.kernel as unknown as {
        onOutboxTicketDelivered(t: Ticket, r: typeof repo, e: OutboxEntry): Promise<void>;
      }
    ).onOutboxTicketDelivered(current, repo, entry);
  }

  async function tags(fx: Fixture): Promise<string[]> {
    return (await git(fx.repoPath, "tag", "--list")).split("\n").filter(Boolean);
  }

  for (const preset of ["smart", "guarded"] as const) {
    it(`(a) ${preset}: milestone waits for a human and local_merge never auto-releases`, async () => {
      const fx = await setup(preset);
      const ms = await fx.kernel.createMilestone({
        repoId: REPO_ID,
        name: "Release 1.8.4",
        targetVersion: "1.8.4",
        requirements: [],
      });
      expect(ms.status).toBe("ready_to_release");
      const pending = await fx.store.listInboxItems({ repoId: REPO_ID, status: "pending" });
      expect(pending.filter((i) => i.kind === "milestone_ready")).toHaveLength(1);
      expect(await tags(fx)).toEqual([]);

      await fx.kernel.cancelMilestone(ms.id); // clear the card; delivery alone must not release either
      const t = await seedTicket(fx, { issueNumber: 6, file: "a.txt", status: "delivered" });
      await land(fx, t);

      expect(await tags(fx)).toEqual([]);
      expect(await git(fx.originPath, "rev-parse", "refs/heads/main")).toBe(fx.baseSha);
      expect(await git(fx.repoPath, "show", "HEAD:package.json")).toContain('"version": "1.8.3"');
      expect(await ghCalls(fx)).toEqual([]);
      await fx.kernel.reconcileAutonomousReleases();
      expect(await tags(fx)).toEqual([]);
    });
  }

  it("(b) autonomous: delivery auto-bumps, squashes, tags, pushes, closes the issue; reconcile is idempotent", async () => {
    const fx = await setup("autonomous");
    const t = await seedTicket(fx, { issueNumber: 6, file: "b.txt", status: "delivered" });
    await commitFile(fx.repoPath, "extra.txt", "x\n", "wip extra");
    await land(fx, t);

    expect(await tags(fx)).toEqual(["v1.8.4"]);
    expect(await git(fx.repoPath, "cat-file", "-t", "refs/tags/v1.8.4")).toBe("tag");
    expect(await git(fx.repoPath, "show", "HEAD:package.json")).toContain('"version": "1.8.4"');
    // Squashed onto origin/main: exactly one clean release commit with a readable subject.
    expect(await git(fx.repoPath, "rev-list", "--count", `${fx.baseSha}..HEAD`)).toBe("1");
    const subject = await git(fx.repoPath, "log", "-1", "--format=%s");
    expect(subject).toStartWith("feat: release v1.8.4");
    expect(subject).not.toContain("scope:");
    // Pushed branch + tag.
    const head = await git(fx.repoPath, "rev-parse", "HEAD");
    expect(await git(fx.originPath, "rev-parse", "refs/heads/main")).toBe(head);
    expect(await git(fx.originPath, "rev-parse", "--verify", "refs/tags/v1.8.4^{commit}")).toBe(head);
    // Linked issue closed only after the real push.
    expect((await fx.store.getTicket(t.id))?.githubIssueClosedAt).toBeDefined();
    const calls = await ghCalls(fx);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toStartWith("issue close 6 --repo acme/app");
    // No human card; the milestone is released.
    const milestones = await fx.kernel.listMilestones(REPO_ID);
    expect(milestones.map((m) => m.status)).toEqual(["released"]);
    expect(milestones[0]?.releasedTag).toBe("v1.8.4");
    expect(await fx.store.listInboxItems({ repoId: REPO_ID, status: "pending" })).toHaveLength(0);

    // Idempotent: nothing left to publish → no v1.8.5, no extra milestone, no extra gh call.
    await fx.kernel.reconcileAutonomousReleases();
    await fx.kernel.reconcileAutonomousReleases();
    expect(await tags(fx)).toEqual(["v1.8.4"]);
    expect(await fx.kernel.listMilestones(REPO_ID)).toHaveLength(1);
    expect(await ghCalls(fx)).toHaveLength(1);
  });

  it("(c) autonomous: no early release while another ticket is in flight; one patch release after the last", async () => {
    const fx = await setup("autonomous");
    const first = await seedTicket(fx, { issueNumber: 1, file: "c1.txt", status: "delivered" });
    const second = await seedTicket(fx, { issueNumber: 2, file: "c2.txt", status: "queued" });

    await land(fx, first);
    expect(await tags(fx)).toEqual([]);
    expect(await git(fx.originPath, "rev-parse", "refs/heads/main")).toBe(fx.baseSha);
    await fx.kernel.reconcileAutonomousReleases();
    expect(await tags(fx)).toEqual([]);

    await land(fx, second, "c2.txt");
    expect(await tags(fx)).toEqual(["v1.8.4"]);
    expect(await git(fx.repoPath, "rev-list", "--count", `${fx.baseSha}..HEAD`)).toBe("1");
    expect(await git(fx.originPath, "rev-parse", "refs/heads/main")).toBe(
      await git(fx.repoPath, "rev-parse", "HEAD"),
    );
    const notes = (await fx.kernel.listMilestones(REPO_ID))[0]?.releaseNotesEn ?? "";
    expect(notes).toContain("c1.txt");
    expect(notes).toContain("c2.txt");
    expect(notes).not.toContain("scope:");
    await fx.kernel.reconcileAutonomousReleases();
    expect(await tags(fx)).toEqual(["v1.8.4"]);
  });

  it("(d) autonomous: a blocked push rolls back locally, raises one inbox card and never retries in a loop", async () => {
    const fx = await setup("autonomous");
    const hook = join(fx.originPath, "hooks", "pre-receive");
    await mkdir(join(fx.originPath, "hooks"), { recursive: true });
    await writeFile(hook, "#!/bin/sh\necho 'remote offline' >&2\nexit 1\n", "utf8");
    await chmod(hook, 0o755);

    const t = await seedTicket(fx, { issueNumber: 9, file: "d.txt", status: "delivered" });
    const headBefore = await git(fx.repoPath, "rev-parse", "HEAD");
    await land(fx, t);

    // Local state fully restored so a human retry from the inbox can succeed.
    expect(await tags(fx)).toEqual([]);
    expect(await git(fx.repoPath, "rev-parse", "HEAD")).toBe(headBefore);
    expect(await git(fx.repoPath, "show", "HEAD:package.json")).toContain('"version": "1.8.3"');
    const milestones = await fx.kernel.listMilestones(REPO_ID);
    expect(milestones.map((m) => m.status)).toEqual(["ready_to_release"]);
    const cards = (await fx.store.listInboxItems({ repoId: REPO_ID, status: "pending" })).filter(
      (i) => i.kind === "milestone_ready",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]?.summary).toContain("Auto-release blocked");
    expect(await ghCalls(fx)).toEqual([]);

    await fx.kernel.reconcileAutonomousReleases();
    expect(await fx.kernel.listMilestones(REPO_ID)).toHaveLength(1);
  });
});
