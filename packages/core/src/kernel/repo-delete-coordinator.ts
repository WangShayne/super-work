import type { RepoConfig } from "../types.ts";
import { isTerminalTicketStatus, nowIso } from "../utils.ts";
import type { KernelCoordinatorContext } from "./context.ts";

export interface DeleteRepoKernelResult {
  repo: RepoConfig;
  deletedTickets: number;
  cleanedWorktrees: number;
  stoppedPreviews: number;
  artifactUris: string[];
}

export async function deleteRepoOp(
  ctx: KernelCoordinatorContext,
  repoId: string,
): Promise<DeleteRepoKernelResult | null> {
  const repo = await ctx.stateStore.getRepo(repoId);
  if (!repo) {
    return null;
  }

  // 1. Stop any running preview sessions bound to this repository
  let stoppedPreviews = 0;
  if (ctx.previewProvider) {
    const sessions = await ctx.previewProvider.listPreviews(repoId).catch(() => []);
    for (const s of sessions) {
      const stopped = await ctx.previewProvider.stopPreview(s.id).catch(() => null);
      if (stopped) stoppedPreviews += 1;
    }
  }

  // 2. Abort active worker runs, await in-flight stage promises to settle, then clean worktrees
  const initialTickets = await ctx.stateStore.listTickets({ repoId });
  for (const ticket of initialTickets) {
    ctx.pendingSteers.delete(ticket.id);
    if (!isTerminalTicketStatus(ticket.status)) {
      ticket.status = "cancelled";
      ticket.updatedAt = nowIso();
      await ctx.stateStore.saveTicket(ticket).catch(() => {});
    }
    const ac = ctx.abortControllers.get(ticket.id);
    if (ac) {
      ac.abort();
      ctx.abortControllers.delete(ticket.id);
    }
  }

  const inflight = initialTickets
    .map((t) => ctx.activeTicketRuns.get(t.id))
    .filter((p): p is Promise<void> => Boolean(p));
  if (inflight.length > 0) {
    await Promise.allSettled(inflight);
  }

  const tickets = await ctx.stateStore.listTickets({ repoId });
  let cleanedWorktrees = 0;
  for (const ticket of tickets) {
    if (!isTerminalTicketStatus(ticket.status)) {
      ticket.status = "cancelled";
      ticket.updatedAt = nowIso();
      await ctx.stateStore.saveTicket(ticket).catch(() => {});
    }
    if (ticket.worktreePath && !ticket.worktreeCleanedAt) {
      await ctx.workspace
        .cleanupWorkspace(ticket.worktreePath, repo.rootPath)
        .then(() => {
          cleanedWorktrees += 1;
        })
        .catch(() => {});
    }
    if (ctx.workspace.cleanupTicketCheckpoints) {
      await ctx.workspace.cleanupTicketCheckpoints(repo.rootPath, ticket.id).catch(() => {});
    }
  }

  if (ctx.workspace.cleanupWarmWorktrees) {
    const warmCleaned = await ctx.workspace
      .cleanupWarmWorktrees(repoId, repo.rootPath)
      .catch(() => 0);
    cleanedWorktrees += warmCleaned;
  }

  // 3. Cascade delete repository metadata & child entities from StateStore
  if (!ctx.stateStore.deleteRepo) {
    throw new Error("StateStore implementation does not support deleteRepo");
  }
  const cascade = await ctx.stateStore.deleteRepo(repoId);
  if (!cascade.deleted) {
    return null;
  }

  ctx.emitEvent({
    type: "repo_deleted",
    repoId,
    timestamp: nowIso(),
  });

  return {
    repo,
    deletedTickets: cascade.deletedTickets,
    cleanedWorktrees,
    stoppedPreviews,
    artifactUris: cascade.artifactUris,
  };
}
