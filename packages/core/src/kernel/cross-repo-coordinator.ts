// v2.0.0 Cross-Repo Full-Stack Coordinator — Multi-Repo Intake, Contract Drift Reconcile,
// Unified Barrier Sign-Off, Companion PR Cross-Linking & 1-Click Atomic Group Revert.

import {
  ALL_PROJECTS_SCOPE_ID,
  buildCompanionPrMarkdown,
  buildCrossRepoIntakePlan,
  detectCrossRepoTargets,
  evaluateCrossRepoContractDrift,
  inferRepoFullStackRole,
  parseCrossRepoMentions,
} from "../cross-repo-orchestrator.ts";
import { synthesizeRequirementTitle } from "../intake.ts";
import type {
  BarrierGroupRevertResult,
  CompanionPrLink,
  CrossRepoContractSpec,
  InboxItem,
  OutboxEntry,
  RepoConfig,
  RequirementIntakeInput,
  RequirementIntakePlan,
  SystemSetupConfig,
  Ticket,
  WorkspaceGroupMemberRole,
} from "../types.ts";
import { isTerminalTicketStatus, newId, nowIso } from "../utils.ts";
import type { KernelCoordinatorContext } from "./context.ts";
import { revertTicketDeliveryOp, steerTicketOp } from "./kernel-ticket-ops.ts";

/**
 * Checks whether an intake request targets `ALL_PROJECTS` (`__all__`), a `WorkspaceGroup`,
 * or explicitly `@repo:path`-mentions 2+ registered repositories.
 * Returns `{ plan, primaryRepoId }` when multi-repo routing applies, or `null` for ordinary single-repo intake.
 */
export async function planCrossRepoIntakeIfApplicableOp(
  stateStore: KernelCoordinatorContext["stateStore"],
  input: RequirementIntakeInput,
): Promise<{ plan: RequirementIntakePlan; primaryRepoId: string; workspaceGroupId?: string } | null> {
  const allRepos = await stateStore.listRepos();
  if (allRepos.length === 0) return null;

  const setup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
  const groups = setup?.workspaceGroups ?? [];
  const explicitGroup =
    (input.workspaceGroupId
      ? groups.find((g) => g.id === input.workspaceGroupId)
      : undefined) ??
    groups.find((g) => g.id === input.repoId);

  const isAllProjects = input.repoId === ALL_PROJECTS_SCOPE_ID || !input.repoId?.trim();
  const mentions = parseCrossRepoMentions(input.requirement, allRepos);
  const mentionedRepoIds = new Set(mentions.map((m) => m.repoId));

  if (!isAllProjects && !explicitGroup && mentionedRepoIds.size < 2) {
    return null;
  }

  const fallbackRepo =
    allRepos.find((r) => r.id === input.repoId) ?? allRepos[0]!;
  const targets = detectCrossRepoTargets({
    requirement: input.requirement,
    repos: allRepos,
    workspaceGroup: explicitGroup,
    fallbackPrimaryRepo: fallbackRepo,
  });

  if (targets.length === 0) return null;
  const primaryRepo =
    targets.find((t) => t.role === "upstream")?.repo ??
    targets[0]!.repo;

  // If `ALL_PROJECTS` only matched a single repo and no WorkspaceGroup was forced, delegate to normal single-repo intake on that matched repo!
  if (targets.length === 1 && !explicitGroup) {
    return null;
  }

  const title = synthesizeRequirementTitle(input.requirement, input.title);
  const plan = buildCrossRepoIntakePlan({
    title,
    requirement: input.requirement,
    targets,
    defaultTemplate: input.template ?? primaryRepo.defaultTemplate,
    workspaceGroup: explicitGroup,
  });

  return {
    plan,
    primaryRepoId: primaryRepo.id,
    workspaceGroupId: explicitGroup?.id,
  };
}

/**
 * Resolves the concrete `repoId` when `input.repoId` is `'__all__'` or a `wsg_...` WorkspaceGroup ID
 * and only 1 target repo matched.
 */
export async function resolveEffectiveIntakeRepoId(
  stateStore: KernelCoordinatorContext["stateStore"],
  input: RequirementIntakeInput,
): Promise<string> {
  if (
    input.repoId &&
    input.repoId !== ALL_PROJECTS_SCOPE_ID &&
    !input.repoId.startsWith("wsg_")
  ) {
    return input.repoId;
  }
  const allRepos = await stateStore.listRepos();
  if (allRepos.length === 0) {
    throw new Error("No repositories registered yet.");
  }
  const setup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
  const group = (setup?.workspaceGroups ?? []).find(
    (g) => g.id === (input.workspaceGroupId ?? input.repoId),
  );
  const targets = detectCrossRepoTargets({
    requirement: input.requirement,
    repos: allRepos,
    workspaceGroup: group,
    fallbackPrimaryRepo: allRepos[0]!,
  });
  return targets[0]?.repo.id ?? allRepos[0]!.id;
}

/**
 * Attaches `crossRepoContract`, `workspaceGroupId`, and `crossRepoRole` onto a newly created Cross-Repo Epic & subtasks.
 */
export async function attachCrossRepoMetadataToEpicOp(
  stateStore: KernelCoordinatorContext["stateStore"],
  emitEvent: KernelCoordinatorContext["emitEvent"],
  input: {
    epic: Ticket;
    subtasks: Ticket[];
    contract?: CrossRepoContractSpec;
    workspaceGroupId?: string;
  },
): Promise<{ epic: Ticket; subtasks: Ticket[] }> {
  const allRepos = await stateStore.listRepos();
  const repoById = new Map(allRepos.map((r) => [r.id, r]));
  const distinctRepos = new Set(input.subtasks.map((s) => s.repoId));
  if (distinctRepos.size < 2 && !input.contract && !input.workspaceGroupId) {
    return { epic: input.epic, subtasks: input.subtasks };
  }

  const setup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
  const group = input.workspaceGroupId
    ? (setup?.workspaceGroups ?? []).find((g) => g.id === input.workspaceGroupId)
    : undefined;
  const groupRoleByRepo = new Map(
    (group?.members ?? []).map((m) => [m.repoId, m.role] as const),
  );

  const ts = nowIso();
  const updatedEpic: Ticket = {
    ...input.epic,
    inlineMemory: {
      ...input.epic.inlineMemory,
      ...(input.contract ? { crossRepoContract: input.contract } : {}),
      ...(input.workspaceGroupId ? { workspaceGroupId: input.workspaceGroupId } : {}),
    },
    updatedAt: ts,
  };
  await stateStore.saveTicket(updatedEpic);
  emitEvent({ type: "ticket_updated", ticket: updatedEpic, timestamp: ts });

  const updatedSubtasks: Ticket[] = [];
  for (const sub of input.subtasks) {
    const repo = repoById.get(sub.repoId);
    const inferredRole: WorkspaceGroupMemberRole =
      groupRoleByRepo.get(sub.repoId) ??
      (input.contract?.upstreamRepoId === sub.repoId
        ? "upstream"
        : input.contract?.downstreamRepoIds.includes(sub.repoId)
          ? "downstream"
          : repo
            ? inferRepoFullStackRole(repo)
            : "peer");
    const nextSub: Ticket = {
      ...sub,
      inlineMemory: {
        ...sub.inlineMemory,
        ...(input.contract ? { crossRepoContract: input.contract } : {}),
        ...(input.workspaceGroupId ? { workspaceGroupId: input.workspaceGroupId } : {}),
        crossRepoRole: inferredRole,
      },
      updatedAt: ts,
    };
    await stateStore.saveTicket(nextSub);
    emitEvent({ type: "ticket_updated", ticket: nextSub, timestamp: ts });
    updatedSubtasks.push(nextSub);
  }

  return { epic: updatedEpic, subtasks: updatedSubtasks };
}

/**
 * Contract-First Parallel Drift Reconciliation (`Q2`):
 * When an upstream cross-repo subtask finishes coding and enters delivery/outbox, extracts actual
 * routes/exports from its diff and checks against `CrossRepoContractSpec`.
 * If drift is found, records `contractDriftReport` and wakes up downstream subtasks at most once (`contractReconcileCount < 1`).
 */
export async function reconcileCrossRepoContractIfNeededOp(
  ctx: KernelCoordinatorContext,
  ticket: Ticket,
  repo: RepoConfig | null | undefined,
): Promise<void> {
  const contract = ticket.inlineMemory.crossRepoContract;
  if (!contract || contract.executionStrategy !== "contract_first_parallel") return;
  if (ticket.inlineMemory.crossRepoRole !== "upstream" && contract.upstreamRepoId !== ticket.repoId) {
    return;
  }
  if (!ticket.parentTicketId || !ticket.worktreePath || !repo) return;

  let diffText = "";
  try {
    diffText = await ctx.workspace.getDiff(ticket.worktreePath, repo.baseBranch);
  } catch {
    return;
  }
  if (!diffText.trim()) return;

  const driftReport = evaluateCrossRepoContractDrift({
    contract,
    upstreamTicketId: ticket.id,
    upstreamDiffText: diffText,
  });

  const ts = nowIso();
  const parentEpic = await ctx.stateStore.getTicket(ticket.parentTicketId);
  if (parentEpic) {
    const updatedEpic: Ticket = {
      ...parentEpic,
      inlineMemory: {
        ...parentEpic.inlineMemory,
        contractDriftReport: driftReport,
      },
      updatedAt: ts,
    };
    await ctx.stateStore.saveTicket(updatedEpic);
    ctx.emitEvent({ type: "ticket_updated", ticket: updatedEpic, timestamp: ts });
  }

  if (!driftReport.drifted || !driftReport.reconcilePrompt) return;

  const allTickets = await ctx.stateStore.listTickets();
  const downstreamSiblings = allTickets.filter(
    (t) =>
      t.parentTicketId === ticket.parentTicketId &&
      t.id !== ticket.id &&
      (t.inlineMemory.crossRepoRole === "downstream" ||
        contract.downstreamRepoIds.includes(t.repoId)) &&
      (t.inlineMemory.contractReconcileCount ?? 0) < 1 &&
      t.status !== "cancelled",
  );

  for (const ds of downstreamSiblings) {
    const bumped: Ticket = {
      ...ds,
      inlineMemory: {
        ...ds.inlineMemory,
        contractDriftReport: driftReport,
        contractReconcileCount: (ds.inlineMemory.contractReconcileCount ?? 0) + 1,
      },
      updatedAt: ts,
    };
    await ctx.stateStore.saveTicket(bumped);

    if (!isTerminalTicketStatus(bumped.status) && bumped.status !== "outbox_pending") {
      await steerTicketOp(ctx, bumped.id, {
        instruction: driftReport.reconcilePrompt,
      }).catch(() => {});
    } else if (bumped.status === "outbox_pending") {
      // Cancel awaiting outbox entries & supersede individual signoffs so downstream reconciles cleanly!
      const dsOutbox = await ctx.stateStore.listOutboxEntries({ ticketId: bumped.id });
      for (const obx of dsOutbox) {
        if (obx.status === "awaiting_approval" || obx.status === "pending") {
          await ctx.stateStore.updateOutboxEntry({
            ...obx,
            status: "cancelled",
            updatedAt: ts,
          });
        }
      }
      const requeued: Ticket = {
        ...bumped,
        status: "queued",
        currentStage: "implement",
        stageRetries: 0,
        inlineMemory: {
          ...bumped.inlineMemory,
          activeHint: driftReport.reconcilePrompt,
        },
        updatedAt: ts,
      };
      await ctx.stateStore.saveTicket(requeued);
      ctx.emitEvent({ type: "ticket_updated", ticket: requeued, timestamp: ts });
    }
  }
}

function roleMergeOrder(role?: WorkspaceGroupMemberRole): number {
  switch (role) {
    case "shared_lib":
      return 1;
    case "upstream":
      return 2;
    case "peer":
      return 3;
    case "downstream":
      return 4;
    default:
      return 3;
  }
}

/** Builds Companion PR/MR metadata & appends recommended merge order block to Outbox summary. */
export async function buildCompanionLinksForTicketOp(
  ctx: KernelCoordinatorContext,
  ticket: Ticket,
): Promise<{ links: CompanionPrLink[]; markdown: string }> {
  if (!ticket.barrierGroupId) return { links: [], markdown: "" };
  const [allTickets, allRepos] = await Promise.all([
    ctx.stateStore.listTickets(),
    ctx.stateStore.listRepos(),
  ]);
  const repoById = new Map(allRepos.map((r) => [r.id, r]));
  const siblings = allTickets.filter(
    (t) => t.barrierGroupId === ticket.barrierGroupId && !t.isEpic && t.status !== "cancelled",
  );
  const distinctRepos = new Set(siblings.map((s) => s.repoId));
  if (distinctRepos.size < 2) return { links: [], markdown: "" };

  const links: CompanionPrLink[] = siblings.map((s) => ({
    ticketId: s.id,
    repoId: s.repoId,
    repoName: repoById.get(s.repoId)?.name ?? s.repoId,
    role: s.inlineMemory.crossRepoRole,
    branchName: s.branchName,
    prNumber: s.prNumber,
    prUrl: s.prUrl,
    mergeOrder: roleMergeOrder(s.inlineMemory.crossRepoRole),
  }));

  return {
    links,
    markdown: buildCompanionPrMarkdown(links, ticket.id),
  };
}

/**
 * Unified Cross-Repo Sign-Off Card (`Q3`):
 * If `ticket` is a child of a multi-repo Epic (`barrierGroupId`), suppresses per-child `outbox_signoff`
 * spam and emits ONE coalesced `outbox_signoff` InboxItem on `parentEpic` once all active siblings
 * reach `outbox_pending` / `delivered`.
 * Returns `true` when unified coalescing handled sign-off (so caller skips creating a per-child InboxItem).
 */
export async function maybeCoalesceCrossRepoSignoffOp(
  ctx: KernelCoordinatorContext,
  ticket: Ticket,
): Promise<boolean> {
  if (!ticket.parentTicketId || !ticket.barrierGroupId) return false;
  const parentEpic = await ctx.stateStore.getTicket(ticket.parentTicketId);
  if (!parentEpic || !parentEpic.isEpic) return false;

  const [allTickets, allRepos, existingInbox] = await Promise.all([
    ctx.stateStore.listTickets(),
    ctx.stateStore.listRepos(),
    ctx.stateStore.listInboxItems({ status: "pending" }),
  ]);
  const siblings = allTickets.filter(
    (t) => t.parentTicketId === parentEpic.id && t.status !== "cancelled",
  );
  const distinctRepos = new Set(siblings.map((s) => s.repoId));
  if (distinctRepos.size < 2) return false;

  // Check if all active siblings have reached `outbox_pending` or `delivered`
  const allReadyForBarrier = siblings.every(
    (s) => s.status === "outbox_pending" || s.status === "delivered",
  );
  if (!allReadyForBarrier) {
    return true; // Suppress individual card until remaining cross-repo siblings arrive!
  }

  // Avoid duplicate pending unified card for this parentEpic
  const alreadyPending = existingInbox.find(
    (i) =>
      i.ticketId === parentEpic.id &&
      i.kind === "outbox_signoff" &&
      i.contextPayload?.isUnifiedCrossRepoSignoff === true,
  );
  if (alreadyPending) return true;

  const repoById = new Map(allRepos.map((r) => [r.id, r]));
  const childOutboxIds: string[] = [];
  const childSummaries: Array<{
    ticketId: string;
    repoId: string;
    repoName: string;
    role?: string;
    branchName?: string;
    action: string;
    riskScore?: number;
  }> = [];

  let maxRiskScore = 0;
  let primaryAction: "local_merge" | "push_and_create_pr" = "local_merge";

  for (const sib of siblings) {
    const entries = await ctx.stateStore.listOutboxEntries({
      ticketId: sib.id,
      status: "awaiting_approval",
    });
    for (const e of entries) {
      childOutboxIds.push(e.id);
      if (e.action === "push_and_create_pr") primaryAction = "push_and_create_pr";
      const score = sib.riskAssessment?.score ?? 0;
      if (score > maxRiskScore) maxRiskScore = score;
      childSummaries.push({
        ticketId: sib.id,
        repoId: sib.repoId,
        repoName: repoById.get(sib.repoId)?.name ?? sib.repoId,
        role: sib.inlineMemory.crossRepoRole,
        branchName: sib.branchName,
        action: e.action,
        riskScore: sib.riskAssessment?.score,
      });
    }
  }

  if (childOutboxIds.length === 0) return true;

  // Deterministic ID prevents race-condition duplicate cards when parallel cross-repo siblings finish simultaneously!
  const unifiedId = `inb_xrepo_${parentEpic.id}`;
  const existingUnified = await ctx.stateStore.getInboxItem(unifiedId);
  if (existingUnified && existingUnified.status === "pending") {
    return true;
  }

  const ts = nowIso();
  const repoNames = childSummaries.map((c) => c.repoName).join(" + ");
  const drift = parentEpic.inlineMemory.contractDriftReport;
  const driftBadge = drift
    ? drift.drifted
      ? " · Contract drift auto-reconciled"
      : " · Contract verified zero-drift"
    : "";

  const unifiedInbox: InboxItem = {
    id: existingUnified ? newId("inb") : unifiedId,
    repoId: parentEpic.repoId,
    ticketId: parentEpic.id,
    kind: "outbox_signoff",
    status: "pending",
    title: `Sign off Full-Stack Delivery (${repoNames}): ${parentEpic.title}`,
    summary: `All ${siblings.length} cross-repo branches (${repoNames}) passed gates${driftBadge} [Max Risk ${maxRiskScore}/100]. Approve once to release the entire barrier atomically.`,
    contextPayload: {
      isUnifiedCrossRepoSignoff: true,
      barrierGroupId: ticket.barrierGroupId,
      action: primaryAction,
      childOutboxIds,
      childSummaries,
      contractDriftReport: drift,
    },
    createdAt: ts,
  };
  await ctx.stateStore.saveInboxItem(unifiedInbox);
  ctx.emitEvent({ type: "inbox_created", item: unifiedInbox, timestamp: ts });
  return true;
}

/**
 * Resolves a Unified Cross-Repo Sign-Off Card (`isUnifiedCrossRepoSignoff === true`),
 * releasing or cancelling all child `awaiting_approval` Outbox entries across repositories together!
 */
export async function resolveUnifiedCrossRepoSignoffOp(
  ctx: KernelCoordinatorContext,
  item: InboxItem,
  parentEpic: Ticket,
  decision: "approved" | "rejected",
  note?: string,
  deliveryAction?: "local_merge" | "push_and_create_pr",
): Promise<Ticket> {
  const ts = nowIso();
  const childOutboxIds = Array.isArray(item.contextPayload.childOutboxIds)
    ? (item.contextPayload.childOutboxIds as string[])
    : [];
  const allTickets = await ctx.stateStore.listTickets();
  const siblings = allTickets.filter(
    (t) => t.parentTicketId === parentEpic.id && t.status !== "cancelled",
  );
  const ticketById = new Map(siblings.map((s) => [s.id, s]));

  const targetEntries: OutboxEntry[] = [];
  if (childOutboxIds.length > 0) {
    for (const obxId of childOutboxIds) {
      const found = await ctx.stateStore.getOutboxEntry(obxId);
      if (found && found.status === "awaiting_approval") targetEntries.push(found);
    }
  } else {
    for (const sib of siblings) {
      const awaiting = await ctx.stateStore.listOutboxEntries({
        ticketId: sib.id,
        status: "awaiting_approval",
      });
      targetEntries.push(...awaiting);
    }
  }

  for (const entry of targetEntries) {
    const childTicket = ticketById.get(entry.ticketId) ?? (await ctx.stateStore.getTicket(entry.ticketId));
    const childRepo = await ctx.stateStore.getRepo(entry.repoId);
    const updatedEntry: OutboxEntry = {
      ...entry,
      action: decision === "approved" && deliveryAction ? deliveryAction : entry.action,
      status: decision === "approved" ? "pending" : "cancelled",
      nextAttemptAt: ts,
      updatedAt: ts,
    };
    await ctx.stateStore.updateOutboxEntry(updatedEntry);
    if (decision === "approved") {
      ctx.emitEvent({ type: "outbox_queued", entry: updatedEntry, timestamp: ts });
      if (updatedEntry.action === "local_merge" && childTicket && childRepo) {
        await ctx.ensureMergeTrainForOutbox(updatedEntry, childTicket, childRepo);
      }
    } else if (childTicket) {
      const cancelledChild: Ticket = {
        ...childTicket,
        status: "cancelled",
        errorMessage: note ?? "Cross-repo barrier sign-off rejected",
        updatedAt: ts,
      };
      await ctx.stateStore.saveTicket(cancelledChild);
      ctx.emitEvent({ type: "ticket_updated", ticket: cancelledChild, timestamp: ts });
    }
  }

  if (decision === "rejected") {
    const cancelledEpic: Ticket = {
      ...parentEpic,
      status: "cancelled",
      errorMessage: note ?? "Cross-repo barrier sign-off rejected",
      updatedAt: ts,
    };
    await ctx.stateStore.saveTicket(cancelledEpic);
    ctx.emitEvent({ type: "ticket_updated", ticket: cancelledEpic, timestamp: ts });
    return cancelledEpic;
  }

  return parentEpic;
}

/**
 * 1-Click Atomic Barrier Group Revert (`Q3`):
 * Reverts all locally-merged tickets sharing `barrierGroupId` in reverse dependency order
 * (`downstream` -> `peer` -> `upstream` -> `shared_lib`) so consumers revert before providers!
 */
export async function revertBarrierGroupOp(
  ctx: KernelCoordinatorContext,
  barrierGroupId: string,
): Promise<BarrierGroupRevertResult> {
  const cleanGroupId = barrierGroupId.trim();
  if (!cleanGroupId) {
    throw new Error("barrierGroupId is required.");
  }
  const [allTickets, allRepos] = await Promise.all([
    ctx.stateStore.listTickets(),
    ctx.stateStore.listRepos(),
  ]);
  const repoById = new Map(allRepos.map((r) => [r.id, r]));
  const groupTickets = allTickets.filter(
    (t) => t.barrierGroupId === cleanGroupId && !t.isEpic,
  );
  if (groupTickets.length === 0) {
    throw new Error(`No tickets found for barrierGroupId '${cleanGroupId}'`);
  }

  // Reverse order: downstream (4) -> peer (3) -> upstream (2) -> shared_lib (1)
  const ordered = [...groupTickets].sort(
    (a, b) =>
      roleMergeOrder(b.inlineMemory.crossRepoRole) -
      roleMergeOrder(a.inlineMemory.crossRepoRole),
  );

  const revertedTickets: BarrierGroupRevertResult["revertedTickets"] = [];
  const skippedTickets: BarrierGroupRevertResult["skippedTickets"] = [];

  for (const t of ordered) {
    if (t.revertedAt) {
      skippedTickets.push({
        ticketId: t.id,
        repoId: t.repoId,
        reason: "Already reverted",
      });
      continue;
    }
    if (t.status !== "delivered") {
      skippedTickets.push({
        ticketId: t.id,
        repoId: t.repoId,
        reason: `Ticket status is '${t.status}' (not delivered)`,
      });
      continue;
    }
    try {
      const res = await revertTicketDeliveryOp(ctx, t.id);
      revertedTickets.push({
        ticketId: t.id,
        repoId: t.repoId,
        repoName: repoById.get(t.repoId)?.name ?? t.repoId,
        revertCommitSha: res.revertCommitSha,
      });
    } catch (err) {
      skippedTickets.push({
        ticketId: t.id,
        repoId: t.repoId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const ts = nowIso();
  const parentEpic = allTickets.find(
    (t) => t.isEpic && (t.id === cleanGroupId || t.barrierGroupId === cleanGroupId),
  );
  if (parentEpic && revertedTickets.length > 0 && !parentEpic.revertedAt) {
    const updatedEpic: Ticket = {
      ...parentEpic,
      revertedAt: ts,
      updatedAt: ts,
    };
    await ctx.stateStore.saveTicket(updatedEpic);
    ctx.emitEvent({ type: "ticket_updated", ticket: updatedEpic, timestamp: ts });
  }

  return {
    barrierGroupId: cleanGroupId,
    revertedTickets,
    skippedTickets,
    revertedAt: ts,
  };
}
