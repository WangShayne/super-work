import type { OutboxEntry, RepoConfig, Ticket } from "../types.ts";
import { newId, nowIso } from "../utils.ts";
import type { KernelCoordinatorContext } from "./context.ts";

export interface IssueCandidate {
  ticket: Ticket;
  issueNumber: number;
}

export interface ReleaseMeta {
  commitSha?: string;
  tag?: string;
}

const ISSUE_THREAD_KEY = /^(?:gh:[^:]+|github|gl:[^:]+|gitlab):issue:(\d+)$/;

/** Resolve the linked GitHub/GitLab Issue: ticket field → source trigger → thread key. */
export async function resolveTicketGithubIssueNumber(
  ctx: KernelCoordinatorContext,
  ticket: Ticket,
): Promise<number | undefined> {
  if (typeof ticket.githubIssueNumber === "number") return ticket.githubIssueNumber;
  const trigger = await ctx.stateStore.getTrigger(ticket.sourceTriggerId).catch(() => null);
  if (
    (trigger?.source === "github_issue" || trigger?.source === "gitlab_issue") &&
    typeof trigger.payload?.issueNumber === "number"
  ) {
    return trigger.payload.issueNumber;
  }
  const thread = await ctx.stateStore.getThread(ticket.threadId).catch(() => null);
  const match = thread ? ISSUE_THREAD_KEY.exec(thread.threadKey) : null;
  return match ? Number(match[1]) : undefined;
}

/** Delivered, non-reverted, not-yet-closed issue tickets whose merge commit is on the local base branch. */
export async function collectUnclosedIssueTicketsOnBranch(
  ctx: KernelCoordinatorContext,
  repo: RepoConfig,
): Promise<IssueCandidate[]> {
  const tickets = await ctx.stateStore.listTickets({ repoId: repo.id });
  const out: IssueCandidate[] = [];
  for (const ticket of tickets) {
    if (ticket.status !== "delivered" || ticket.revertedAt || ticket.githubIssueClosedAt) continue;
    const issueNumber = await resolveTicketGithubIssueNumber(ctx, ticket);
    if (issueNumber === undefined) continue;
    if (ctx.workspace.isCommitAncestor && ticket.mergedCommitSha) {
      const onBranch = await ctx.workspace
        .isCommitAncestor(repo.rootPath, ticket.mergedCommitSha, repo.baseBranch)
        .catch(() => false);
      if (!onBranch) continue;
    }
    out.push({ ticket, issueNumber });
  }
  return out;
}

function buildCloseComment(repo: RepoConfig, meta?: ReleaseMeta): string {
  const where = meta?.tag
    ? ` in \`${meta.tag}\``
    : meta?.commitSha
      ? ` (\`${meta.commitSha.slice(0, 7)}\`)`
      : "";
  // `[super-work]` prefix keeps the poller from re-ingesting our own comment.
  return `[super-work] Resolved and pushed to \`origin/${repo.baseBranch}\`${where}.`;
}

/** Enqueue `close_issue` outbox entries after a verified remote push; returns the issue numbers actually closed. */
export async function closePushedGithubIssuesOp(
  ctx: KernelCoordinatorContext,
  repo: RepoConfig,
  candidates: IssueCandidate[],
  releaseMeta?: ReleaseMeta,
): Promise<number[]> {
  if ((!repo.githubRepo && !repo.gitlabProjectPath) || candidates.length === 0) return [];

  const byIssue = new Map<number, IssueCandidate[]>();
  for (const c of candidates) byIssue.set(c.issueNumber, [...(byIssue.get(c.issueNumber) ?? []), c]);

  const suffix = releaseMeta?.tag ?? releaseMeta?.commitSha ?? "push";
  const queued: Array<{ entry: OutboxEntry; group: IssueCandidate[] }> = [];
  for (const [issueNumber, group] of byIssue) {
    const ts = nowIso();
    const entry: OutboxEntry = {
      id: newId("obx"),
      repoId: repo.id,
      ticketId: group[0]!.ticket.id,
      action: "close_issue",
      idempotencyKey: `close-issue:${repo.id}:${issueNumber}:${suffix}`,
      payload: {
        number: issueNumber,
        commitSha: releaseMeta?.commitSha,
        tag: releaseMeta?.tag,
        baseBranch: repo.baseBranch,
        body: buildCloseComment(repo, releaseMeta),
      },
      status: "pending",
      attempts: 0,
      nextAttemptAt: ts,
      createdAt: ts,
      updatedAt: ts,
    };
    await ctx.stateStore.enqueueOutbox(entry);
    ctx.emitEvent({ type: "outbox_queued", entry, timestamp: ts });
    queued.push({ entry, group });
  }

  await ctx.flushOutbox();

  const closed: number[] = [];
  for (const { entry, group } of queued) {
    const latest = await ctx.stateStore.getOutboxEntry(entry.id);
    const closedMode = latest?.resultPayload?.mode;
    if (
      latest?.status !== "sent" ||
      (closedMode !== "github_issue_closed" && closedMode !== "gitlab_issue_closed")
    ) {
      continue;
    }
    closed.push(Number(entry.payload.number));
    for (const { ticket } of group) {
      const fresh = (await ctx.stateStore.getTicket(ticket.id)) ?? ticket;
      const ts = nowIso();
      const updated: Ticket = { ...fresh, githubIssueClosedAt: ts, updatedAt: ts };
      await ctx.stateStore.saveTicket(updated);
      ctx.emitEvent({ type: "ticket_updated", ticket: updated, timestamp: ts });
    }
  }
  return closed;
}
