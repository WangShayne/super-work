// v1.9.0 Lazy per-repo Warm Worktree Pool (1 idle pre-warmed worktree per active repo).
import { existsSync } from "node:fs";
import { access, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { RepoConfig } from "@super-work/core";
import { runGit } from "./git-command-runner.ts";
import { ensureRepoNodeModulesImpl } from "./git-node-modules-links.ts";
import type { GitWorkspaceContext } from "./git-workspace-context.ts";

const inflightWarmByRepo = new Map<string, Promise<{ worktreePath: string; reused: boolean } | null>>();

export function getWarmWorktreesRoot(worktreesDir: string): string {
  return join(dirname(resolve(worktreesDir)), "warm-worktrees");
}

export function getRepoWarmWorktreePath(worktreesDir: string, repoId: string): string {
  const safeId = repoId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return join(getWarmWorktreesRoot(worktreesDir), safeId);
}

/**
 * Lazily pre-warms 1 detached worktree at `repo.baseBranch` with `node_modules` linked
 * and `setupCommands` executed so the next ticket claims a ready workspace in <100ms.
 */
export async function warmWorkspaceImpl(
  ctx: GitWorkspaceContext,
  repo: RepoConfig,
): Promise<{ worktreePath: string; reused: boolean } | null> {
  const existingPromise = inflightWarmByRepo.get(repo.id);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<{ worktreePath: string; reused: boolean } | null> => {
    if (!repo.rootPath || !existsSync(repo.rootPath)) return null;
    const headCheck = await runGit(["rev-parse", "--verify", "HEAD"], repo.rootPath);
    if (headCheck.exitCode !== 0) return null;

    const warmRoot = getWarmWorktreesRoot(ctx.worktreesDir);
    const warmPath = getRepoWarmWorktreePath(ctx.worktreesDir, repo.id);
    await mkdir(warmRoot, { recursive: true });

    const targetRef = repo.baseBranch || "HEAD";
    const targetShaRes = await runGit(["rev-parse", "--verify", targetRef], repo.rootPath);
    const targetSha =
      targetShaRes.exitCode === 0 ? targetShaRes.stdout.trim() : headCheck.stdout.trim();

    try {
      await access(join(warmPath, ".git"));
      // Sync existing warm worktree cleanly to latest baseBranch SHA
      await runGit(["reset", "--hard", targetSha], warmPath);
      await runGit(["clean", "-fd"], warmPath);
      if ((repo.setupCommands ?? []).length === 0) {
        await ensureRepoNodeModulesImpl(repo.rootPath);
      }
      await ctx.linkRepoNodeModules(repo.rootPath, warmPath);
      return { worktreePath: warmPath, reused: true };
    } catch {
      // Create fresh warm worktree below
    }

    await runGit(["worktree", "prune"], repo.rootPath);
    if (existsSync(warmPath)) {
      await rm(warmPath, { recursive: true, force: true }).catch(() => {});
      await runGit(["worktree", "prune"], repo.rootPath);
    }

    const addRes = await runGit(
      ["worktree", "add", "--detach", warmPath, targetSha],
      repo.rootPath,
    );
    if (addRes.exitCode !== 0) {
      return null;
    }

    const setupCommands = (repo.setupCommands ?? []).map((c) => c.trim()).filter(Boolean);
    if (setupCommands.length === 0) {
      await ensureRepoNodeModulesImpl(repo.rootPath);
    }
    await ctx.linkRepoNodeModules(repo.rootPath, warmPath);

    if (setupCommands.length > 0) {
      const setupRes = await ctx.runVerificationCommands(warmPath, setupCommands, 120);
      if (!setupRes.ok) {
        await ctx.cleanupWorkspace(warmPath, repo.rootPath).catch(() => {});
        return null;
      }
    }

    return { worktreePath: warmPath, reused: false };
  })().finally(() => {
    inflightWarmByRepo.delete(repo.id);
  });

  inflightWarmByRepo.set(repo.id, task);
  return task;
}

/**
 * Attempt to atomically claim the pre-warmed worktree for a brand-new ticket branch,
 * then trigger an async background replenish for the next ticket.
 */
export async function claimWarmWorkspaceImpl(
  ctx: GitWorkspaceContext,
  input: {
    repo: RepoConfig;
    worktreePath: string;
    branchName: string;
    startPoint: string;
  },
): Promise<boolean> {
  const { repo, worktreePath, branchName, startPoint } = input;
  // Never block on an in-progress warm-up; only claim when already ready on disk
  if (inflightWarmByRepo.has(repo.id)) return false;

  const warmPath = getRepoWarmWorktreePath(ctx.worktreesDir, repo.id);
  if (!existsSync(join(warmPath, ".git")) || existsSync(worktreePath)) {
    return false;
  }

  await mkdir(dirname(resolve(worktreePath)), { recursive: true });
  const moveRes = await runGit(["worktree", "move", warmPath, worktreePath], repo.rootPath);
  if (moveRes.exitCode !== 0) {
    // Fallback cleanly if git worktree move cannot relocate (e.g. locked / cross-device)
    return false;
  }

  const checkoutRes = await runGit(["checkout", "-B", branchName, startPoint], worktreePath);
  if (checkoutRes.exitCode !== 0) {
    await ctx.cleanupWorkspace(worktreePath, repo.rootPath).catch(() => {});
    return false;
  }

  if (startPoint !== repo.baseBranch) {
    await runGit(["update-ref", ctx.worktreeBaseRef(worktreePath), "HEAD"], worktreePath);
  }
  await ctx.linkRepoNodeModules(repo.rootPath, worktreePath);

  // Replenish warm slot asynchronously in background without blocking ticket execution
  queueMicrotask(() => {
    void warmWorkspaceImpl(ctx, repo).catch(() => {});
  });

  return true;
}

/** Clean up pre-warmed worktrees for a specific deleted repo or all warm worktrees. */
export async function cleanupWarmWorktreesImpl(
  ctx: GitWorkspaceContext,
  repoId?: string,
  rootRepoPath?: string,
): Promise<number> {
  const warmRoot = getWarmWorktreesRoot(ctx.worktreesDir);
  if (!existsSync(warmRoot)) return 0;

  if (repoId) {
    const inflight = inflightWarmByRepo.get(repoId);
    if (inflight) {
      await inflight.catch(() => {});
    }
    const warmPath = getRepoWarmWorktreePath(ctx.worktreesDir, repoId);
    if (!existsSync(warmPath)) return 0;
    await ctx.cleanupWorkspace(warmPath, rootRepoPath).catch(async () => {
      await rm(warmPath, { recursive: true, force: true }).catch(() => {});
    });
    return 1;
  }

  let cleaned = 0;
  const entries = await readdir(warmRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const p = join(warmRoot, entry.name);
    await ctx.cleanupWorkspace(p, rootRepoPath).catch(async () => {
      await rm(p, { recursive: true, force: true }).catch(() => {});
    });
    cleaned += 1;
  }
  return cleaned;
}
