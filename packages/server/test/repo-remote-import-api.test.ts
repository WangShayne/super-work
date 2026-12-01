import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { SuperWorkKernel, type OutboxExecutor, type RepoConfig } from "@super-work/core";
import {
  CliEnvironmentScanner,
  FsArtifactStore,
  GitWorktreeProvider,
  HeuristicControlLLM,
  MockWorkerDriver,
  MutableControlPlaneLLM,
  SqliteStateStore,
  runGit,
} from "@super-work/drivers";
import { createServerApp } from "../src/app.ts";

describe("v1.8.4 repo import APIs", () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    for (const d of tempDirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "sw-v184-"));
    tempDirs.push(dir);
    // bare remote + a seed clone used to push commits
    const bare = join(dir, "remote.git");
    await runGit(["init", "--bare", "-b", "trunk", bare], dir);
    const seed = join(dir, "seed");
    await runGit(["clone", bare, seed], dir);
    await runGit(["config", "user.name", "T"], seed);
    await runGit(["config", "user.email", "t@example.com"], seed);
    await runGit(["checkout", "-B", "trunk"], seed);
    await writeFile(join(seed, "a.txt"), "1\n", "utf8");
    await runGit(["add", "."], seed);
    await runGit(["commit", "-m", "c1"], seed);
    await runGit(["push", "origin", "trunk"], seed);

    const stateStore = new SqliteStateStore(join(dir, "state.db"));
    const artifactStore = new FsArtifactStore(join(dir, "artifacts"));
    const mutableLlm = new MutableControlPlaneLLM(new HeuristicControlLLM());
    const outboxExecutor: OutboxExecutor = { async execute() { return { mode: "local_branch_ready" }; } };
    const kernel = new SuperWorkKernel({
      stateStore,
      artifactStore,
      workspace: new GitWorktreeProvider(join(dir, "worktrees")),
      llm: mutableLlm,
      drivers: [new MockWorkerDriver({ engine: "mock", stepDelayMs: 1 })],
      outboxExecutor,
    });
    const cliScanner = new CliEnvironmentScanner({
      which: () => null,
      runCmd: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    const app = createServerApp({ kernel, stateStore, artifactStore, mutableLlm, cliScanner });
    const post = (path: string, body?: unknown) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
    return { dir, bare, seed, app, post };
  }

  it("GET /api/repos/browse-dirs lists dirs, flags git repos first, hides dotdirs", async () => {
    const { dir, app } = await setup();
    await mkdir(join(dir, ".hidden"));
    await mkdir(join(dir, "aaa-plain"));
    const res = await app.request(`/api/repos/browse-dirs?path=${encodeURIComponent(dir)}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entries: Array<{ name: string; isGitRepo: boolean }>;
      parentPath: string | null;
    };
    const names = body.entries.map((e) => e.name);
    expect(names).not.toContain(".hidden");
    expect(body.entries.find((e) => e.name === "seed")?.isGitRepo).toBe(true);
    expect(names.indexOf("seed")).toBeLessThan(names.indexOf("aaa-plain"));
    expect(body.parentPath).toBeTruthy();
    expect((await app.request("/api/repos/browse-dirs?path=/definitely/not/here")).status).toBe(400);
  });

  it("POST /api/repos/verify-remote parses branches and repo name", async () => {
    const { bare, post } = await setup();
    const res = await post("/api/repos/verify-remote", { remoteUrl: bare });
    // bare local path is not owner/repo shorthand → rejected as unsupported unless file://
    expect(res.status).toBe(400);
    const ok = await post("/api/repos/verify-remote", { remoteUrl: `file://${bare}` });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      ok: boolean;
      defaultBranch?: string;
      branches: string[];
      repoName: string;
      suggestedTargetDir: string;
    };
    expect(body.ok).toBe(true);
    expect(body.defaultBranch).toBe("trunk");
    expect(body.branches).toContain("trunk");
    expect(body.repoName).toBe("remote");
    expect(body.suggestedTargetDir.endsWith("remote")).toBe(true);
    const bad = await post("/api/repos/verify-remote", { remoteUrl: "file:///nope/missing.git" });
    expect(((await bad.json()) as { ok: boolean }).ok).toBe(false);
  });

  it("clone-or-pull clones, then pulls idempotently reusing the repo id; token never lands in config", async () => {
    const { dir, bare, seed, post } = await setup();
    const target = join(dir, "work", "clone");
    const token = "ghp_SUPERSECRETTOKEN123";
    const payload = { remoteUrl: `file://${bare}`, targetDir: target, auth: { mode: "token", token } };

    const first = await post("/api/repos/clone-or-pull", payload);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { repo: RepoConfig; action: string };
    expect(firstBody.action).toBe("cloned");
    expect(firstBody.repo.baseBranch).toBe("trunk");
    expect(JSON.stringify(firstBody)).not.toContain(token);

    await writeFile(join(seed, "b.txt"), "2\n", "utf8");
    await runGit(["add", "."], seed);
    await runGit(["commit", "-m", "c2"], seed);
    await runGit(["push", "origin", "trunk"], seed);

    const second = await post("/api/repos/clone-or-pull", payload);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { repo: RepoConfig; action: string };
    expect(secondBody.action).toBe("pulled");
    expect(secondBody.repo.id).toBe(firstBody.repo.id);
    expect(await readFile(join(target, "b.txt"), "utf8")).toBe("2\n");

    const cfg = await readFile(join(target, ".git", "config"), "utf8");
    expect(cfg).not.toContain(token);
    expect(cfg.toLowerCase()).not.toContain("authorization");
  });

  it("clone-or-pull rejects a non-empty, non-git target with 400", async () => {
    const { dir, bare, post } = await setup();
    const target = join(dir, "occupied");
    await mkdir(target);
    await writeFile(join(target, "x.txt"), "x", "utf8");
    const res = await post("/api/repos/clone-or-pull", { remoteUrl: `file://${bare}`, targetDir: target });
    expect(res.status).toBe(400);
  });

  it("clone-or-pull rejects an existing repo whose origin differs from the requested remote", async () => {
    const { dir, bare, seed, post } = await setup();
    // `seed` is a git repo whose origin is the bare remote; request a different URL for it.
    const other = join(dir, "other.git");
    await runGit(["init", "--bare", "-b", "trunk", other], dir);
    const res = await post("/api/repos/clone-or-pull", { remoteUrl: `file://${other}`, targetDir: seed });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("does not match");
    // Same remote still works.
    const ok = await post("/api/repos/clone-or-pull", { remoteUrl: `file://${bare}`, targetDir: seed });
    expect(ok.status).toBe(200);
  });

  it("rejects ssh key paths containing shell metacharacters", async () => {
    const { bare, post } = await setup();
    for (const sshKeyPath of ['/tmp/k"; touch /tmp/pwn; "', "/tmp/$(id)", "/tmp/`id`"]) {
      const res = await post("/api/repos/verify-remote", {
        remoteUrl: `file://${bare}`,
        auth: { mode: "ssh_key", sshKeyPath },
      });
      expect(res.status).toBe(400);
    }
  });
});
