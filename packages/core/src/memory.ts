import { selectRelevantCasesForContext } from "./casebook.ts";
import { formatUpstreamHandoversForPrompt } from "./handover.ts";
import type { ArtifactStore, StateStore } from "./ports.ts";
import type {
  ChainOfRecall,
  HandoverDigest,
  InlineStageNote,
  MemorySearchHit,
  ReviewEvidencePacket,
  ReviewFinding,
  SmokeCheckConfig,
  SpillArtifact,
  StageKind,
  StageRun,
  Ticket,
  WorkerStreamEvent,
} from "./types.ts";

export interface WorkerPromptOptions {
  verificationCommands?: string[];
  smokeCheck?: SmokeCheckConfig;
  repoConventions?: string;
  playbookContext?: string;
  casebookContext?: string;
  upstreamHandovers?: HandoverDigest[];
  surgicalContextPack?: string;
  reviewEvidence?: ReviewEvidencePacket;
  worktreePath?: string;
  /** v1.9.5 On-demand matched SKILL.md & AGENTS.md/CLAUDE.md guidance. */
  skillsContext?: string;
  /** v1.9.5 Summary of connected read-only external MCP tools available in this turn. */
  mcpToolsSummary?: string;
}

const REVIEW_EVIDENCE_BASE_MAX_CHARS = 2800;
const REVIEW_EVIDENCE_PARITY_MAX_CHARS = 3200;

function formatRefactorParity(p: NonNullable<ReviewEvidencePacket["refactorParity"]>): string {
  const lines = [
    `### Safe-Refactor Symbol Migration Summary`,
    `Target: ${p.targetFile}; lines ${p.lineCountBefore ?? "?"} -> ${p.lineCountAfter} (max ${p.maxLines}); exports preserved: ${p.exportsPreserved ? "yes" : "no"}; migrated symbols: ${p.migratedSymbolsCount}`,
    `New modules (${p.newModuleFiles.length}): ${p.newModuleFiles.slice(0, 8).join(", ") || "(none)"}${p.newModuleFiles.length > 8 ? " …" : ""}`,
  ];
  if (p.symbolMigrationSummary) lines.push(p.symbolMigrationSummary.slice(0, 500));
  return lines.join("\n");
}

export function formatReviewEvidence(packet: ReviewEvidencePacket): string {
  const base = packet.baseBranch;
  const head = [
    `## Authoritative Review Diff & Gate Evidence`,
    `Committed diff target: \`git diff ${base}...HEAD\` (base branch: ${base}).`,
    `NOTE: a clean working tree does NOT mean an empty diff — the implementation is already committed on the branch. Review the committed branch diff above, not \`git diff\` of uncommitted changes.`,
  ].join("\n");
  const gateLines = [
    `Preceding gate: ${packet.gatePassed ? "PASS" : "FAIL"}`,
    `Gate commands: ${packet.gateCommands.length > 0 ? packet.gateCommands.join(" && ") : "(none)"}`,
    ...(packet.gateDurationMs !== undefined ? [`Gate duration: ${packet.gateDurationMs}ms`] : []),
    `Gate summary: ${packet.gateSummary.replace(/\s+/g, " ").trim().slice(0, 400)}`,
  ].join("\n");

  const parityBlock = packet.refactorParity ? formatRefactorParity(packet.refactorParity) : "";
  const maxChars = packet.refactorParity
    ? REVIEW_EVIDENCE_PARITY_MAX_CHARS
    : REVIEW_EVIDENCE_BASE_MAX_CHARS;
  const budgetFor = (used: number) => Math.max(0, maxChars - used);
  const fixed = head.length + gateLines.length + parityBlock.length + 80;
  const filesBudget = Math.min(900, budgetFor(fixed));
  let filesBlock = "";
  const shown: string[] = [];
  for (const f of packet.changedFiles) {
    const next = [...shown, f].join(", ");
    if (next.length > filesBudget) break;
    shown.push(f);
  }
  const hidden = packet.changedFiles.length - shown.length;
  filesBlock = `Changed files (${packet.changedFiles.length}): ${shown.join(", ") || "(none)"}${hidden > 0 ? ` (+${hidden} more)` : ""}`;

  const statBudget = Math.max(0, budgetFor(fixed + filesBlock.length) - 40);
  const stat = packet.diffStat.trim();
  const statBlock = stat
    ? `Diff stat:\n${stat.length > statBudget ? `${stat.slice(0, statBudget)}\n…(truncated)` : stat}`
    : `Diff stat: (unavailable)`;

  return [head, filesBlock, statBlock, gateLines, ...(parityBlock ? [parityBlock] : [])]
    .join("\n")
    .slice(0, maxChars);
}

export class MemoryManager {
  constructor(
    private readonly stateStore: StateStore,
    private readonly artifactStore: ArtifactStore,
  ) {}

  buildWorkerPromptContext(
    ticket: Ticket,
    stage: StageKind,
    relatedMemory: MemorySearchHit[],
    optionsOrCommands?: string[] | WorkerPromptOptions,
  ): string {
    const opts: WorkerPromptOptions = Array.isArray(optionsOrCommands)
      ? { verificationCommands: optionsOrCommands }
      : (optionsOrCommands ?? {});
    const verificationCommands = opts.verificationCommands;
    const sections: string[] = [];

    sections.push(`# Super-Work Task Context`);
    sections.push(`Ticket: ${ticket.id} — ${ticket.title}`);
    sections.push(`Stage: ${stage.toUpperCase()} (Template: ${ticket.template})`);
    sections.push(`Goal: ${ticket.inlineMemory.goal}`);

    if (ticket.description && ticket.description !== ticket.inlineMemory.goal) {
      sections.push(`\n## Description\n${ticket.description}`);
    }

    if (ticket.inlineMemory.acceptanceCriteria.length > 0) {
      sections.push(
        `\n## Acceptance Criteria\n${ticket.inlineMemory.acceptanceCriteria
          .map((c) => `- ${c}`)
          .join("\n")}`,
      );
    }

    if (ticket.inlineMemory.alignedSpec) {
      const spec = ticket.inlineMemory.alignedSpec;
      const decisionLines = spec.decisions.map(
        (d) => `- [R${d.round} · ${d.questionId}] ${d.question} -> **${d.answer}**`,
      );
      sections.push(
        [
          `\n## Aligned Specification Contract (Human-Approved Pre-Flight Decisions)`,
          `Summary: ${spec.summary}`,
          ...(decisionLines.length > 0 ? [`Agreed Decisions:\n${decisionLines.join("\n")}`] : []),
          `Treat every agreed decision above as an authoritative design constraint during implementation and review.`,
        ].join("\n"),
      );
    }

    sections.push(`\n## Mandate (Immutable Scope & Constraints)`);
    sections.push(`- Allowed paths: ${ticket.mandate.allowedPaths.join(", ") || "**"}`);
    sections.push(`- Forbidden paths: ${ticket.mandate.forbiddenPaths.join(", ")}`);
    sections.push(`- External side effects prohibited: NEVER run git push, git tag for release pushing, gh pr create, or external API mutations directly; super-work handles delivery, tagging, and remote push via Outbox / Milestone Release. If the user prompt mentions pushing or tagging, complete all code/version/doc/test changes in the worktree and DO NOT request clarification about git push vs Mandate.`);
    if (verificationCommands && verificationCommands.length > 0) {
      sections.push(
        `- Deterministic verification gate: ${verificationCommands.join(" && ")} (executed automatically by super-work after implement and rebase)`,
      );
    }
    if (opts.smokeCheck?.enabled && opts.smokeCheck.startCommand?.trim()) {
      sections.push(
        `- Ephemeral runtime smoke gate: \`${opts.smokeCheck.startCommand}\` probed at \`${opts.smokeCheck.readyUrl || "http://127.0.0.1:$PORT"}\` (dynamic $PORT env injected by super-work)`,
      );
    }

    if (opts.repoConventions?.trim()) {
      sections.push(`\n## Repository Engineering Conventions\n${opts.repoConventions.trim()}`);
    }

    if (opts.skillsContext?.trim()) {
      sections.push(`\n## Active Domain Skills & Agent Guidelines\n${opts.skillsContext.trim()}`);
    }

    if (opts.mcpToolsSummary?.trim()) {
      sections.push(`\n## Connected Read-Only External MCP Tools\n${opts.mcpToolsSummary.trim()}`);
    }

    if (opts.worktreePath?.trim() && (stage === "plan" || stage === "review")) {
      sections.push(
        `\n## WORKTREE_CWD\nWORKTREE_CWD=${opts.worktreePath.trim()}\nUse relative paths inside the worktree, or this exact WORKTREE_CWD value. Never re-type or guess host user directory prefixes (e.g. /Users/<name>/...) manually.`,
      );
    }

    if (opts.surgicalContextPack?.trim()) {
      sections.push(
        `\n## Surgical Symbol & Line Map\n${opts.surgicalContextPack.trim().slice(0, 2400)}`,
      );
    }

    if (ticket.inlineMemory.mentionedPaths && ticket.inlineMemory.mentionedPaths.length > 0) {
      sections.push(
        `\n## Pinned Repository Files (@mentions)\nThe user explicitly referenced these paths — inspect them first:\n${ticket.inlineMemory.mentionedPaths.map((p) => `- \`${p}\``).join("\n")}`,
      );
    }

    if (ticket.inlineMemory.resolvedLinks && ticket.inlineMemory.resolvedLinks.length > 0) {
      const linkBlocks = ticket.inlineMemory.resolvedLinks.map((lnk) => {
        const header = `### [${lnk.provider.toUpperCase()} ${lnk.kind.toUpperCase()} #${lnk.number}] ${lnk.title} (${lnk.state ?? "open"})`;
        const meta = `URL: ${lnk.url}${lnk.branchName ? ` | Branch: \`${lnk.branchName}\`` : ""}${lnk.author ? ` | Author: @${lnk.author}` : ""}`;
        const body = lnk.bodyExcerpt ? `Description:\n${lnk.bodyExcerpt.slice(0, 1200)}` : "";
        const comments = lnk.commentsSummary ? `Recent Discussion:\n${lnk.commentsSummary.slice(0, 1200)}` : "";
        return [header, meta, body, comments].filter(Boolean).join("\n");
      });
      sections.push(`\n## Linked Issue / PR / MR Context\n${linkBlocks.join("\n\n")}`);
    }

    if (ticket.inlineMemory.attachments && ticket.inlineMemory.attachments.length > 0) {
      const attLines = ticket.inlineMemory.attachments.map((att, i) => {
        const loc = att.storagePath ? ` (read-only image file: \`${att.storagePath}\`)` : "";
        const digest = att.visionDigest?.trim()
          ? `\n  Visual Digest: ${att.visionDigest.trim().slice(0, 1000)}`
          : "";
        return `- Screenshot #${i + 1}: \`${att.fileName}\` (${att.mimeType}, ${Math.max(1, Math.round(att.byteSize / 1024))} KB)${loc}${digest}`;
      });
      sections.push(
        `\n## Attached Screenshots & Visual Context\n${attLines.join("\n")}`,
      );
    }

    if (stage === "review" && opts.reviewEvidence) {
      sections.push(`\n${formatReviewEvidence(opts.reviewEvidence)}`);
    }

    if (opts.playbookContext?.trim()) {
      sections.push(`\n## Repository Playbook (Learned Rules & Guardrails)\n${opts.playbookContext.trim()}`);
    }

    if (opts.casebookContext?.trim()) {
      sections.push(`\n## Historical Verified Cases & Warnings (Casebook)\n${opts.casebookContext.trim()}`);
    }

    if (opts.upstreamHandovers && opts.upstreamHandovers.length > 0) {
      const handoverBlock = formatUpstreamHandoversForPrompt(opts.upstreamHandovers);
      if (handoverBlock) {
        sections.push(`\n## Upstream Dependency Contracts (Handover Digest)\n${handoverBlock}`);
      }
    }

    if (ticket.inlineMemory.planSummary) {
      sections.push(`\n## Approved Plan Summary (Inline)\n${ticket.inlineMemory.planSummary}`);
    }

    if (ticket.inlineMemory.stageNotes.length > 0) {
      const recentNotes = ticket.inlineMemory.stageNotes.slice(-4);
      const formattedNotes = recentNotes
        .map(
          (note) =>
            `- [${note.stage.toUpperCase()} via ${note.engine}] ${note.summary}` +
            (note.changedFiles.length > 0 ? ` (Files: ${note.changedFiles.join(", ")})` : "") +
            (note.spillArtifactIds.length > 0 ? ` [Spill IDs: ${note.spillArtifactIds.join(", ")}]` : ""),
        )
        .join("\n");
      sections.push(`\n## Prior Stage Handover (Inline Memory)\n${formattedNotes}`);
    }

    if (ticket.inlineMemory.threadUpdates.length > 0) {
      const recentUpdates = ticket.inlineMemory.threadUpdates.slice(-5);
      sections.push(
        `\n## Follow-Up Thread Updates\n${recentUpdates
          .map((u) => `- (${u.createdAt}) ${u.message}`)
          .join("\n")}`,
      );
    }

    if (ticket.inlineMemory.activeHint) {
      sections.push(`\n## Active Guidance / Feedback (Address This First)\n${ticket.inlineMemory.activeHint}`);
    }

    if (relatedMemory.length > 0) {
      const pointers = relatedMemory
        .filter((m) => m.ticketId !== ticket.id)
        .slice(0, 3)
        .map((m) => `- [${m.ticketId}] ${m.title}: ${m.snippet}`);
      if (pointers.length > 0) {
        sections.push(`\n## Related Historical Recall (Chain of Recall)\n${pointers.join("\n")}`);
      }
    }

    sections.push(`\n## Stage Instructions (${stage})`);
    sections.push(stageInstructionFor(stage));
    if (
      stage === "implement" &&
      (ticket.template === "lean" || ticket.template === "fast") &&
      !ticket.inlineMemory.planSummary
    ) {
      sections.push(
        `INLINE PLAN-FIRST: No separate plan stage ran. Briefly map target files and edge cases in 3-5 bullets, then implement directly in this turn without broad repository-wide exploration.`,
      );
    }
    if (stage === "implement" && verificationCommands && verificationCommands.length > 0) {
      sections.push(
        `AVOID DUPLICATE FULL BUILDS: super-work runs \`${verificationCommands.join(" && ")}\` automatically right after your turn. Inside your turn, run ONLY fast targeted unit tests for the specific file(s) you touched (plus quick typecheck if needed); skip full-repo test suites and production bundler builds unless debugging a build error.`,
      );
    }
    if (stage === "review" && opts.reviewEvidence) {
      sections.push(
        `FOCUSED DIFF REVIEW: Authoritative diff stats and gate results are already provided above. Inspect \`git diff ${opts.reviewEvidence.baseBranch}...HEAD\` and the touched files directly instead of crawling unrelated directories or re-running full workspace builds.`,
      );
    }
    if (stage === "review" && opts.reviewEvidence?.refactorParity?.exportsPreserved && opts.reviewEvidence.gatePassed) {
      sections.push(
        `SAFE-REFACTOR FAST REVIEW: AST export parity and the verification gate already passed. Treat purely moved declarations as pre-verified; do a focused spot-check (<180s) on behavioral equivalence, edge-case error handling, circular imports, and missing re-exports instead of reading every moved file line by line.`,
      );
    }
    if ((ticket.clarificationCount ?? 0) < 1 && (stage === "plan" || stage === "implement")) {
      sections.push(
        `If blocked by a critical specification ambiguity with >=2 distinct design choices (limit 1 per ticket), output [ASK_HUMAN]: {"question":"...","options":["Option A","Option B"],"recommendedOption":"Option A"}.`,
      );
    }

    return sections.join("\n");
  }

  async recordStageSpillAndNote(input: {
    ticket: Ticket;
    stageRun: StageRun;
    events: WorkerStreamEvent[];
    changedFiles: string[];
    diffText?: string;
    summary: string;
    verificationPassed: boolean;
    reviewApproved?: boolean;
    reviewFindings?: ReviewFinding[];
    extraArtifacts?: SpillArtifact[];
  }): Promise<{ note: InlineStageNote; artifacts: SpillArtifact[] }> {
    const artifacts: SpillArtifact[] = [...(input.extraArtifacts ?? [])];

    const transcriptContent = input.events.map((e) => JSON.stringify(e)).join("\n");
    const transcriptArtifact = await this.artifactStore.writeSpill(
      {
        ticketId: input.ticket.id,
        stageRunId: input.stageRun.id,
        kind: "transcript",
        summary: `${input.stageRun.stage} transcript (${input.stageRun.engine})`,
        ext: "jsonl",
      },
      transcriptContent || "{\"info\":\"empty_transcript\"}\n",
    );
    await this.stateStore.saveArtifact(transcriptArtifact, input.summary);
    artifacts.push(transcriptArtifact);

    if (input.diffText && input.diffText.trim().length > 0) {
      const diffArtifact = await this.artifactStore.writeSpill(
        {
          ticketId: input.ticket.id,
          stageRunId: input.stageRun.id,
          kind: "diff",
          summary: `${input.stageRun.stage} diff (${input.changedFiles.length} files)`,
          ext: "patch",
        },
        input.diffText,
      );
      await this.stateStore.saveArtifact(diffArtifact, input.changedFiles.join(" "));
      artifacts.push(diffArtifact);
    }

    const note: InlineStageNote = {
      stageRunId: input.stageRun.id,
      stage: input.stageRun.stage,
      engine: input.stageRun.engine,
      summary: truncateSummary(input.summary, 600),
      changedFiles: input.changedFiles,
      verificationPassed: input.verificationPassed,
      reviewApproved: input.reviewApproved,
      reviewFindings: input.reviewFindings && input.reviewFindings.length > 0 ? input.reviewFindings : undefined,
      spillArtifactIds: artifacts.map((a) => a.id),
      createdAt: new Date().toISOString(),
    };

    await this.stateStore.indexMemoryDocument({
      entityType: "stage_note",
      entityId: input.stageRun.id,
      ticketId: input.ticket.id,
      repoId: input.ticket.repoId,
      title: `${input.ticket.title} [${input.stageRun.stage}]`,
      body: `${input.summary}\nFiles: ${input.changedFiles.join(", ")}`,
    });

    return { note, artifacts };
  }

  async getChainOfRecall(ticketId: string): Promise<ChainOfRecall | null> {
    const base = await this.stateStore.recallChain(ticketId);
    if (!base) return null;

    if (base.relatedTickets.length === 0) {
      const hits = await this.stateStore.searchMemory(base.ticket.title, 6, base.ticket.repoId);
      const seen = new Set<string>([ticketId]);
      for (const hit of hits) {
        if (seen.has(hit.ticketId)) continue;
        seen.add(hit.ticketId);
        const rel = await this.stateStore.getTicket(hit.ticketId);
        if (rel) {
          base.relatedTickets.push({
            ticketId: rel.id,
            title: rel.title,
            status: rel.status,
            snippet: hit.snippet,
          });
        }
      }
    }

    const repoCases = await this.stateStore.listCasebookEntries(base.ticket.repoId, {
      includeReverted: true,
    });
    const otherCases = repoCases.filter((c) => c.ticketId !== base.ticket.id);
    if (otherCases.length > 0) {
      const ftsHits = await this.stateStore.searchMemory(base.ticket.title, 8, base.ticket.repoId);
      const ftsTicketIds = new Set(ftsHits.map((h) => h.ticketId));
      const matched = selectRelevantCasesForContext({
        cases: otherCases,
        ftsTicketIds,
        targetPaths: base.ticket.mandate.allowedPaths,
        queryText: `${base.ticket.title} ${base.ticket.description}`,
        maxPositive: 3,
        maxChars: 1600,
      });
      const combined = [...matched.positiveCases, ...matched.revertedWarnings];
      if (combined.length > 0) {
        base.matchedCases = combined;
      }
    }

    return base;
  }
}

function stageInstructionFor(stage: StageKind): string {
  switch (stage) {
    case "plan":
      return [
        "Inspect the repository within the allowed paths in read-only mode.",
        "Produce a concise, actionable implementation plan covering files to modify, edge cases, and verification commands.",
        "Do NOT edit files or run destructive commands in this stage.",
        "Do NOT invoke Write or create files such as ~/.claude/plans/*.md; output the full structured plan directly in your response text (stdout).",
      ].join("\n");
    case "spec_test":
      return [
        "TDD RED-GREEN CONTRACT PHASE (`spec_test`): Write ONLY failing/comprehensive automated test files (`*.test.*`, `*.spec.*`, `test/**`, `__tests__/**`) covering every acceptance criterion and edge case.",
        "Do NOT modify production source files in this stage; focus purely on testable behavioral contracts.",
        "These tests will be LOCKED read-only during implementation so the coding worker must truly satisfy them.",
      ].join("\n");
    case "implement":
      return [
        "Implement the requested changes strictly inside the allowed paths.",
        "If locked `spec_test` test files exist in this worktree, they are READ-ONLY—satisfy them via genuine production code without modifying or deleting test assertions.",
        "Only if a pre-written spec test contains a demonstrably contradictory assertion against the task spec, output a single line `SPEC_TEST_CHALLENGE: <concise reason>`.",
        "Run relevant unit/typecheck tests locally to verify your implementation.",
        "Do NOT run git push or create PRs directly. Leave clean changes ready for review.",
      ].join("\n");
    case "review":
      return [
        "Perform an independent adversarial code review of the current worktree diff against the goal, acceptance criteria, Repository Conventions, Playbook, and Mandate.",
        "Check for correctness bugs, security leaks, missing edge cases, regression risks, or out-of-scope modifications.",
        "Classify each finding with severity: 'blocker' (must fix before ship), 'major' (bug/missing requirement/test gap), or 'nit' (minor non-blocking style/cleanup suggestion).",
        "Output a fenced JSON block with the structured findings followed by a final verdict line:",
        "```json",
        '{"verdict":"approved|changes_requested","findings":[{"severity":"blocker|major|nit","file":"path/to/file.ts","line":10,"message":"...","suggestion":"..."}]}',
        "```",
        "End your final summary with `VERDICT: APPROVED` or `VERDICT: REJECTED - <reason>`.",
      ].join("\n");
    case "rebase":
      return [
        "Verify the worktree branch is clean and ready for rebase onto the base branch.",
        "If resolving a merge conflict hint, resolve conflicted files cleanly and re-run verification tests.",
      ].join("\n");
  }
}

function truncateSummary(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 3)}...`;
}
