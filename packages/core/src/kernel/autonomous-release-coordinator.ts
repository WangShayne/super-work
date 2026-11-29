import { normalizeAutonomyPreset } from "../autonomy-preset.ts";
import type { Milestone, RepoConfig, Ticket } from "../types.ts";
import type { KernelCoordinatorContext } from "./context.ts";
import { createMilestoneOp } from "./milestone-coordinator.ts";

/** In-process re-entrancy guard: one auto-release per repo at a time. */
const activeAutoReleaseRepos = new Set<string>();

const BUSY_TRAIN_STATUSES = new Set(["queued", "barrier_waiting", "validating"]);

/** `scope:packages/core/**` style routing prefixes are noise in commit messages / release notes. */
function cleanTicketTitle(ticket: Ticket): string {
  return ticket.title.replace(/\bscope:\S+/g, "").replace(/\s+/g, " ").trim() || ticket.id;
}

function buildReleaseCommitMessage(version: string, titles: string[]): string {
  const subject = `feat: release v${version}`;
  if (titles.length === 0) return subject;
  if (titles.length === 1) return `${subject} — ${titles[0]!.slice(0, 72)}`;
  return `${subject}\n\n${titles.map((t) => `- ${t}`).join("\n")}`;
}

/** True only when the repo is quiescent: nothing in flight that a patch release could slice through. */
async function isRepoQuiescent(ctx: KernelCoordinatorContext, repo: RepoConfig): Promise<boolean> {
  const { stateStore } = ctx;
  if ((await stateStore.listActiveTickets(repo.id)).length > 0) return false;
  const milestones = (await stateStore.listMilestones?.(repo.id)) ?? [];
  if (milestones.some((m) => m.status === "active")) return false;
  const pending = await stateStore.listInboxItems({ repoId: repo.id, status: "pending" });
  // A pending milestone_ready card means a previous attempt was blocked: never retry in a loop.
  if (pending.some((i) => i.kind === "milestone_ready")) return false;
  const campaigns = (await stateStore.listCampaigns?.(repo.id)) ?? [];
  if (campaigns.some((c) => c.status === "running")) return false;
  const train = (await stateStore.listMergeTrainEntries?.({ repoId: repo.id })) ?? [];
  return !train.some((e) => BUSY_TRAIN_STATUSES.has(e.status));
}

/**
 * Autonomous repos: once every ticket has settled and unpushed super-work deliveries sit on the base
 * branch, cut the next patch release (bump → squash → tag → push → close issues) without human sign-off.
 * `lockHeld` must be true when the caller is already inside the repo workspace lock (merge train).
 */
export async function maybeAutoReleaseAutonomousRepoOp(
  ctx: KernelCoordinatorContext,
  repoId: string,
  opts: { lockHeld?: boolean } = {},
): Promise<{ released: boolean; milestone?: Milestone }> {
  const { workspace } = ctx;
  if (activeAutoReleaseRepos.has(repoId)) return { released: false };
  activeAutoReleaseRepos.add(repoId);
  try {
    const repo = await ctx.stateStore.getRepo(repoId);
    if (
      !repo ||
      normalizeAutonomyPreset(repo.autonomyPreset) !== "autonomous" ||
      !workspace.inspectAutoReleaseState ||
      !workspace.executeMilestoneRelease ||
      !workspace.isCommitAncestor
    ) {
      return { released: false };
    }
    if (!(await isRepoQuiescent(ctx, repo))) return { released: false };

    const state = await workspace.inspectAutoReleaseState(repo.rootPath, repo.baseBranch);
    const version = state.nextPatchVersion;
    if (!state.hasOriginRemote || state.divergedFromOrigin || state.unpushedCommitCount <= 0 || !version) {
      return { released: false };
    }

    // Require at least one super-work delivery among the unpushed commits (never publish stray manual commits alone).
    const originRef = `refs/remotes/origin/${repo.baseBranch}`;
    const unpushedDeliveredTickets: Ticket[] = [];
    const delivered = (await ctx.stateStore.listTickets({ repoId: repo.id })).filter(
      (t) => t.status === "delivered" && !t.revertedAt && Boolean(t.mergedCommitSha),
    );
    for (const t of delivered) {
      const onBase = await workspace.isCommitAncestor(repo.rootPath, t.mergedCommitSha!, repo.baseBranch);
      if (!onBase) continue;
      if (state.hasOriginBaseRef && (await workspace.isCommitAncestor(repo.rootPath, t.mergedCommitSha!, originRef))) {
        continue;
      }
      unpushedDeliveredTickets.push(t);
    }
    if (unpushedDeliveredTickets.length === 0) return { released: false };

    const titles = unpushedDeliveredTickets.map(cleanTicketTitle);
    const milestone = await createMilestoneOp(ctx, {
      repoId: repo.id,
      name: `Release v${version}`,
      targetVersion: version,
      requirements: [],
      integrationMode: "direct_main",
      releaseCommitMessage: buildReleaseCommitMessage(version, titles),
      releaseTicketTitles: titles,
      lockHeld: opts.lockHeld,
    });
    return { released: milestone.status === "released", milestone };
  } catch {
    return { released: false };
  } finally {
    activeAutoReleaseRepos.delete(repoId);
  }
}

/** Sweep every autonomous repo (daemon start / preset switched to autonomous). One repo failing never blocks others. */
export async function reconcileAutonomousReleasesOp(ctx: KernelCoordinatorContext): Promise<void> {
  for (const repo of await ctx.stateStore.listRepos()) {
    if (normalizeAutonomyPreset(repo.autonomyPreset) !== "autonomous") continue;
    await maybeAutoReleaseAutonomousRepoOp(ctx, repo.id).catch(() => undefined);
  }
}
