import type { KernelCoordinatorContext } from "./context.ts";
import { closePushedGithubIssuesOp, collectUnclosedIssueTicketsOnBranch } from "./github-issue-sync.ts";

export interface PushRepoBaseBranchResult {
  pushed: true;
  commitSha: string;
  closedIssues: number[];
}

/** Push the local baseBranch to origin (no milestone) and close linked GitHub Issues afterwards. */
export async function pushRepoBaseBranchOp(
  ctx: KernelCoordinatorContext,
  repoId: string,
): Promise<PushRepoBaseBranchResult> {
  const repo = await ctx.stateStore.getRepo(repoId);
  if (!repo) throw new Error(`Repository not found: ${repoId}`);
  if (!ctx.workspace.pushBaseBranch) {
    throw new Error("Workspace provider does not support pushing the base branch");
  }
  const push = ctx.workspace.pushBaseBranch.bind(ctx.workspace);
  const { candidates, commitSha } = await ctx.runWithRepoWorkspaceLock(repo.id, async () => {
    const collected = await collectUnclosedIssueTicketsOnBranch(ctx, repo);
    const res = await push(repo.rootPath, repo.baseBranch);
    return { candidates: collected, commitSha: res.commitSha };
  });
  const closedIssues = await closePushedGithubIssuesOp(ctx, repo, candidates, { commitSha }).catch(
    () => [] as number[],
  );
  return { pushed: true, commitSha, closedIssues };
}
