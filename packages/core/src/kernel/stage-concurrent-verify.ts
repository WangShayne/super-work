// v1.9.0 Concurrent Verification Gate + Heterogeneous Blind Review with fast compile-failure abort.
import { selectReviewEngine } from "../pipeline.ts";
import {
  formatBlockingFindingsForRework,
  parseReviewReport,
} from "../review.ts";
import { buildStageToolProfile } from "../tool-profiler.ts";
import { filterMcpServersForRepo } from "../worker-mcp-safety.ts";
import type {
  InlineStageNote,
  ModelProfile,
  RepoConfig,
  ReviewEvidencePacket,
  ReviewReport,
  SpillArtifact,
  StageRun,
  SystemSetupConfig,
  Ticket,
  WorkerEngineId,
  WorkerStreamEvent,
} from "../types.ts";
import { newId, nowIso } from "../utils.ts";
import type { KernelCoordinatorContext } from "./context.ts";
import { syncAiFindingsToReviewComments } from "./review-comments-coordinator.ts";
import { SpanRecorder } from "./span-recorder.ts";
import { resolveTurnWorkerAuthAndModel, selectStageProfile } from "./stage-engine-helpers.ts";
import { runRepoVerificationGateOp } from "./stage-verification-helpers.ts";

export interface ConcurrentVerifyAndReviewResult {
  gate: Awaited<ReturnType<typeof runRepoVerificationGateOp>>;
  reviewRan: boolean;
  reviewAbortedEarly: boolean;
  reviewApproved?: boolean;
  reviewReport?: ReviewReport;
  reviewReportArtifact?: SpillArtifact;
  reviewNote?: InlineStageNote;
  reviewFeedback?: string;
  reviewCostUsd: number;
  skipSeparateReviewStage: boolean;
}

export async function runImplementGateAndConcurrentReviewOp(
  ctx: KernelCoordinatorContext,
  input: {
    ticket: Ticket;
    repo: RepoConfig;
    implementStageRun: StageRun;
    implementEngine: WorkerEngineId;
    implementProfile?: ModelProfile;
    worktreePath: string;
    effectiveBaseBranch: string;
    changedFiles: string[];
    diffText: string;
    setupConfig: SystemSetupConfig | null | undefined;
    availableEngines: WorkerEngineId[];
    trippedEngines: WorkerEngineId[];
    parentAbortSignal: AbortSignal;
  },
): Promise<ConcurrentVerifyAndReviewResult> {
  const {
    ticket,
    repo,
    implementStageRun,
    implementEngine,
    implementProfile,
    worktreePath,
    effectiveBaseBranch,
    changedFiles,
    diffText,
    setupConfig,
    availableEngines,
    trippedEngines,
    parentAbortSignal,
  } = input;

  // Empty diff needs no separate LLM review; run deterministic gate only.
  if (changedFiles.length === 0 && !diffText.trim()) {
    const gate = await runRepoVerificationGateOp(ctx, ticket, repo, implementStageRun, worktreePath, {
      isFinalDeliveryGate: false,
    });
    return {
      gate,
      reviewRan: false,
      reviewAbortedEarly: false,
      reviewApproved: true,
      reviewCostUsd: 0,
      skipSeparateReviewStage: gate.passed,
    };
  }

  const legacyReviewEngine = selectReviewEngine({
    repo,
    implementEngine,
    availableEngines,
    explicitWatchdogEngine: undefined,
    trippedEngines,
  });
  const reviewSel = await selectStageProfile(ctx, {
    ticket,
    repo,
    stage: "review",
    setupConfig,
    availableEngines,
    trippedEngines,
    legacyEngine: legacyReviewEngine,
    explicitImplementProfileId: implementProfile?.id,
    explicitImplementEngine: implementEngine,
  });

  const reviewDriver = reviewSel.blockedByAllowlist ? undefined : ctx.drivers.get(reviewSel.engine);
  if (!reviewDriver) {
    // Fall back cleanly to serial review stage (which will escalate if blockedByAllowlist)
    const gate = await runRepoVerificationGateOp(ctx, ticket, repo, implementStageRun, worktreePath, {
      isFinalDeliveryGate: false,
    });
    return {
      gate,
      reviewRan: false,
      reviewAbortedEarly: false,
      reviewCostUsd: 0,
      skipSeparateReviewStage: false,
    };
  }

  const reviewAbort = new AbortController();
  const onParentAbort = () => reviewAbort.abort(parentAbortSignal.reason ?? "parent_aborted");
  if (parentAbortSignal.aborted) {
    reviewAbort.abort(parentAbortSignal.reason ?? "parent_aborted");
  } else {
    parentAbortSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  let reviewFinished = false;
  let reviewAbortedByFastGateFailure = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;

  const gatePromise = runRepoVerificationGateOp(ctx, ticket, repo, implementStageRun, worktreePath, {
    isFinalDeliveryGate: false,
  }).then((gate) => {
    if (!gate.passed && !reviewFinished) {
      // Short-circuit blind review immediately on fast compile/test failure to save tokens.
      // Give a tiny 350ms window only if review is already wrapping up its final stream chunk.
      graceTimer = setTimeout(() => {
        if (!reviewFinished && !reviewAbort.signal.aborted) {
          reviewAbortedByFastGateFailure = true;
          reviewAbort.abort("gate_failed_short_circuit");
        }
      }, 350);
    }
    return gate;
  });

  const runConcurrentReview = async (): Promise<{
    ran: boolean;
    aborted: boolean;
    approved?: boolean;
    report?: ReviewReport;
    artifact?: SpillArtifact;
    note?: InlineStageNote;
    feedback?: string;
    costUsd: number;
  }> => {
    const reviewSpans = new SpanRecorder();
    const turnSpan = reviewSpans.start(
      "worker_turn",
      `${reviewDriver.engine} concurrent review`,
    );
    const reviewRun: StageRun = {
      id: newId("run"),
      ticketId: ticket.id,
      stage: "review",
      engine: reviewDriver.engine,
      modelProfileId:
        reviewSel.engine === reviewDriver.engine ? reviewSel.profile?.id : undefined,
      status: "running",
      costUsd: 0,
      startedAt: nowIso(),
    };
    await ctx.stateStore.saveStageRun(reviewRun);
    ctx.emitEvent({
      type: "stage_started",
      ticketId: ticket.id,
      stageRun: reviewRun,
      timestamp: reviewRun.startedAt,
    });

    let diffStat = "";
    try {
      diffStat = (await ctx.workspace.getDiffStat?.(worktreePath, effectiveBaseBranch)) ?? "";
    } catch {
      diffStat = "";
    }

    const targetBase = ticket.targetBranch ?? effectiveBaseBranch;
    const reviewEvidence: ReviewEvidencePacket = {
      baseBranch: targetBase,
      diffStat,
      changedFiles,
      gatePassed: true,
      gateCommands: (repo.verificationCommands ?? []).map((c) => c.trim()).filter(Boolean),
      gateSummary: "Running deterministically in parallel with this blind code review.",
    };
    const basePrompt = await ctx.buildEnrichedWorkerPrompt(ticket, repo, "review", {
      reviewEvidence,
      worktreePath,
      skipHitTracking: true,
    });
    const inlineDiffExcerpt = diffText.trim()
      ? `\n\n## Working Tree Unified Diff vs ${targetBase} (Inspect Directly)\n\`\`\`diff\n${diffText.slice(0, 16_000)}${diffText.length > 16_000 ? "\n... (diff truncated; inspect touched files directly if needed)" : ""}\n\`\`\``
      : "";
    const reviewPrompt = `${basePrompt}${inlineDiffExcerpt}`;
    const turnAuth = resolveTurnWorkerAuthAndModel(
      reviewDriver.engine,
      ticket,
      setupConfig,
      "review",
      reviewSel.engine === reviewDriver.engine ? reviewSel.profile : undefined,
    );
    const imagePaths = (ticket.inlineMemory.attachments ?? [])
      .map((a) => a.storagePath)
      .filter((p): p is string => Boolean(p));
    const reviewMcpServers = filterMcpServersForRepo(setupConfig?.workerMcpServers, repo);

    const events: WorkerStreamEvent[] = [];
    let completedEvent: Extract<WorkerStreamEvent, { type: "completed" }> | null = null;
    let costUsd = 0;

    try {
      const stream = reviewDriver.runTurn(
        {
          ticketId: ticket.id,
          stageRunId: reviewRun.id,
          stage: "review",
          worktreePath,
          prompt: reviewPrompt,
          mandate: ticket.mandate,
          isResume: false,
          ...turnAuth,
          sandboxMode: repo.sandboxMode ?? "balanced",
          rootRepoPath: repo.rootPath,
          ...(imagePaths.length > 0 ? { imagePaths } : {}),
          ...(reviewMcpServers.length > 0 ? { mcpServers: reviewMcpServers } : {}),
        },
        reviewAbort.signal,
      );

      for await (const ev of stream) {
        events.push(ev);
        ctx.emitEvent({
          type: "worker_event",
          ticketId: ticket.id,
          stageRunId: reviewRun.id,
          engine: reviewDriver.engine,
          event: ev,
          timestamp: ev.timestamp,
        });
        if (ev.type === "usage") costUsd += ev.costUsd;
        if (ev.type === "completed") {
          completedEvent = ev;
          if (ev.costUsd !== undefined && costUsd === 0) costUsd = ev.costUsd;
        }
      }
    } catch (err) {
      if (!reviewAbort.signal.aborted) {
        events.push({
          type: "error",
          message: err instanceof Error ? err.message : String(err),
          fatal: true,
          timestamp: nowIso(),
        });
      }
    } finally {
      reviewFinished = true;
    }

    if (reviewAbort.signal.aborted) {
      reviewSpans.end(turnSpan, "skipped", "Aborted after gate failure");
      const abortedRun: StageRun = {
        ...reviewRun,
        status: "aborted",
        costUsd,
        spans: reviewSpans.toArray(),
        toolProfile: buildStageToolProfile(events),
        completedAt: nowIso(),
        summary: reviewAbortedByFastGateFailure
          ? "Short-circuited after deterministic verification gate failed"
          : "Aborted",
      };
      await ctx.stateStore.saveStageRun(abortedRun);
      return { ran: false, aborted: true, costUsd };
    }

    const hasError = !completedEvent && events.some((e) => e.type === "error");
    if (hasError) {
      reviewSpans.end(turnSpan, "failed", "Concurrent review errored; falling back to dedicated review stage");
      await ctx.stateStore.saveStageRun({
        ...reviewRun,
        status: "failed",
        costUsd,
        spans: reviewSpans.toArray(),
        toolProfile: buildStageToolProfile(events),
        completedAt: nowIso(),
        summary: "Concurrent review errored; will retry in review stage",
      });
      return { ran: false, aborted: false, costUsd };
    }

    const textChunks = events
      .filter((e): e is Extract<WorkerStreamEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.text)
      .join("\n");
    const rawSummary = completedEvent?.summary || textChunks || "Concurrent blind review completed";
    const report = parseReviewReport({
      summary: rawSummary,
      textChunks,
      structuredOutput: completedEvent?.structuredOutput,
      engine: reviewDriver.engine,
    });
    const approved = report.verdict === "approved";

    const artifact = await ctx.artifactStore.writeSpill(
      {
        ticketId: ticket.id,
        stageRunId: reviewRun.id,
        kind: "review_report",
        summary: `Review ${report.verdict} (${report.findings.length} finding(s))`,
        ext: "json",
      },
      JSON.stringify(report, null, 2),
    );
    await ctx.stateStore.saveArtifact(
      artifact,
      [
        report.verdict,
        ...report.findings.map((f) => `${f.severity} ${f.file ?? ""} ${f.message}`),
      ].join("\n"),
    );
    if (report.findings.length > 0) {
      await syncAiFindingsToReviewComments(ctx, ticket, report.findings);
    }

    reviewSpans.end(turnSpan, approved ? "ok" : "failed", report.verdict);
    const completedRun: StageRun = {
      ...reviewRun,
      status: approved ? "completed" : "failed",
      costUsd,
      spans: reviewSpans.toArray(),
      toolProfile: buildStageToolProfile(events),
      completedAt: nowIso(),
      summary: rawSummary,
    };
    const { note: reviewNote } = await ctx.memory.recordStageSpillAndNote({
      ticket,
      stageRun: completedRun,
      events,
      changedFiles,
      summary: rawSummary,
      verificationPassed: true,
      reviewApproved: approved,
      reviewFindings: report.findings,
      extraArtifacts: [artifact],
    });
    completedRun.spillTranscriptId = reviewNote.spillArtifactIds[0];
    await ctx.stateStore.saveStageRun(completedRun);
    ctx.emitEvent({
      type: "stage_completed",
      ticketId: ticket.id,
      stageRun: completedRun,
      note: reviewNote,
      timestamp: completedRun.completedAt!,
    });

    const feedback = !approved
      ? report.findings.length > 0
        ? formatBlockingFindingsForRework(report.findings)
        : completedEvent?.structuredOutput?.feedback || rawSummary
      : undefined;

    return {
      ran: true,
      aborted: false,
      approved,
      report,
      artifact,
      note: reviewNote,
      feedback,
      costUsd,
    };
  };

  try {
    const [gate, rev] = await Promise.all([gatePromise, runConcurrentReview()]);
    return {
      gate,
      reviewRan: rev.ran,
      reviewAbortedEarly: rev.aborted,
      reviewApproved: rev.approved,
      reviewReport: rev.report,
      reviewReportArtifact: rev.artifact,
      reviewNote: rev.note,
      reviewFeedback: rev.feedback,
      reviewCostUsd: rev.costUsd,
      skipSeparateReviewStage: gate.passed && rev.ran && rev.approved === true,
    };
  } finally {
    if (graceTimer) clearTimeout(graceTimer);
    parentAbortSignal.removeEventListener("abort", onParentAbort);
  }
}
