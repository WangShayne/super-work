// v1.9.0 Empirical Engine Leaderboard & Adaptive Auto-Pool Ranking — pure, browser-safe.
import type {
  ModelEmpiricalStats,
  ModelProfile,
  WorkerEngineId,
} from "./domain-types/engine.ts";
import { isVisionCapableProfile, profileDriverEngine } from "./model-registry.ts";

export interface RawStageRunMetricRow {
  ticketId: string;
  repoId: string;
  stage: string;
  engine: WorkerEngineId;
  modelProfileId?: string;
  status: string;
  costUsd: number;
  startedAt: string;
  completedAt?: string;
}

export interface RawTicketMetricRow {
  id: string;
  repoId: string;
  status: string;
  stageRetries: number;
  revertedAt?: string;
  activeEngine?: WorkerEngineId;
  activeModelId?: string;
}

export const COLD_START_MIN_RUNS = 3;
export const COLD_START_EXPLORATION_SCORE = 72;

/** Compute a bounded 0..100 composite score from real execution metrics. */
export function computeCompositeModelScore(input: {
  implementRuns: number;
  firstPassRate: number;
  reviewRuns: number;
  reviewPassRate: number;
  deliveredTickets: number;
  revertRate: number;
  avgDurationMs: number;
  avgCostUsd: number;
}): { compositeScore: number; coldStart: boolean } {
  if (input.implementRuns < COLD_START_MIN_RUNS) {
    return { compositeScore: COLD_START_EXPLORATION_SCORE, coldStart: true };
  }

  // 1. First-pass gate quality (0..55)
  const gateComponent = Math.max(0, Math.min(1, input.firstPassRate)) * 55;

  // 2. Delivery stability / non-revert rate (0..20)
  const stabilityRate = input.deliveredTickets > 0 ? 1 - Math.max(0, Math.min(1, input.revertRate)) : 0.9;
  const stabilityComponent = stabilityRate * 20;

  // 3. Wall-clock speed bonus (0..15): <= 45s => 15, 180s => 8, >= 420s => 0
  let speedComponent = 10;
  if (input.avgDurationMs > 0) {
    const sec = input.avgDurationMs / 1000;
    if (sec <= 45) speedComponent = 15;
    else if (sec >= 420) speedComponent = 0;
    else speedComponent = ((420 - sec) / (420 - 45)) * 15;
  }

  // 4. Cost efficiency bonus (0..10): subscription CLI ($0) or <= $0.05 => 10, >= $1.2 => 1
  let costComponent = 10;
  if (input.avgCostUsd > 0.05) {
    if (input.avgCostUsd >= 1.2) costComponent = 1;
    else costComponent = 1 + ((1.2 - input.avgCostUsd) / (1.2 - 0.05)) * 9;
  }

  const raw = gateComponent + stabilityComponent + speedComponent + costComponent;
  return {
    compositeScore: Math.round(Math.max(0, Math.min(100, raw)) * 10) / 10,
    coldStart: false,
  };
}

/** Resolve which ModelProfile a historical stage_run belonged to (explicit modelProfileId or engine fallback). */
function matchRunProfileId(
  run: Pick<RawStageRunMetricRow, "engine" | "modelProfileId">,
  profiles: readonly ModelProfile[],
): string | undefined {
  if (run.modelProfileId && profiles.some((p) => p.id === run.modelProfileId)) {
    return run.modelProfileId;
  }
  const byEngine = profiles.find((p) => profileDriverEngine(p) === run.engine);
  return byEngine?.id;
}

/** Build the empirical leaderboard across all configured ModelProfiles (global or repo-filtered). */
export function buildModelEmpiricalLeaderboard(input: {
  profiles: readonly ModelProfile[];
  stageRuns: readonly RawStageRunMetricRow[];
  tickets: readonly RawTicketMetricRow[];
  repoId?: string;
}): ModelEmpiricalStats[] {
  const { profiles, repoId } = input;
  const runs = repoId ? input.stageRuns.filter((r) => r.repoId === repoId) : input.stageRuns;
  const tickets = repoId ? input.tickets.filter((t) => t.repoId === repoId) : input.tickets;

  // Group implement runs per ticket to identify attempt #1 first-pass success
  const firstImplementRunByTicket = new Map<string, RawStageRunMetricRow>();
  for (const r of runs) {
    if (r.stage !== "implement") continue;
    const prev = firstImplementRunByTicket.get(r.ticketId);
    if (!prev || r.startedAt < prev.startedAt) {
      firstImplementRunByTicket.set(r.ticketId, r);
    }
  }

  const statsMap = new Map<
    string,
    {
      implementRuns: number;
      implementCompleted: number;
      firstPassCount: number;
      reviewRuns: number;
      reviewApprovedCount: number;
      deliveredTickets: number;
      revertedTickets: number;
      durationTotalMs: number;
      durationCount: number;
      totalCostUsd: number;
      costRunCount: number;
      lastUsedAt?: string;
    }
  >();

  const ensureBucket = (id: string) => {
    let b = statsMap.get(id);
    if (!b) {
      b = {
        implementRuns: 0,
        implementCompleted: 0,
        firstPassCount: 0,
        reviewRuns: 0,
        reviewApprovedCount: 0,
        deliveredTickets: 0,
        revertedTickets: 0,
        durationTotalMs: 0,
        durationCount: 0,
        totalCostUsd: 0,
        costRunCount: 0,
      };
      statsMap.set(id, b);
    }
    return b;
  };

  for (const r of runs) {
    if (r.status === "running") continue;
    const pid = matchRunProfileId(r, profiles);
    if (!pid) continue;
    const b = ensureBucket(pid);
    const ts = r.completedAt || r.startedAt;
    if (!b.lastUsedAt || ts > b.lastUsedAt) b.lastUsedAt = ts;

    if (r.stage === "implement") {
      b.implementRuns += 1;
      if (r.status === "completed") {
        b.implementCompleted += 1;
      }
      if (r.startedAt && r.completedAt) {
        const ms = Date.parse(r.completedAt) - Date.parse(r.startedAt);
        if (Number.isFinite(ms) && ms > 0) {
          b.durationTotalMs += ms;
          b.durationCount += 1;
        }
      }
      b.totalCostUsd += Number(r.costUsd || 0);
      b.costRunCount += 1;
    } else if (r.stage === "review") {
      b.reviewRuns += 1;
      if (r.status === "completed") {
        b.reviewApprovedCount += 1;
      }
      b.totalCostUsd += Number(r.costUsd || 0);
    }
  }

  for (const [, firstRun] of firstImplementRunByTicket) {
    if (firstRun.status !== "completed") continue;
    // Count as first-pass when the very first implement run completed cleanly
    const pid = matchRunProfileId(firstRun, profiles);
    if (!pid) continue;
    const ticketRuns = runs.filter((r) => r.ticketId === firstRun.ticketId && r.stage === "implement");
    if (ticketRuns.length === 1) {
      ensureBucket(pid).firstPassCount += 1;
    }
  }

  for (const t of tickets) {
    if (t.status !== "delivered") continue;
    const pid =
      (t.activeModelId && profiles.some((p) => p.id === t.activeModelId) ? t.activeModelId : undefined) ??
      (t.activeEngine ? profiles.find((p) => profileDriverEngine(p) === t.activeEngine)?.id : undefined);
    if (!pid) continue;
    const b = ensureBucket(pid);
    b.deliveredTickets += 1;
    if (t.revertedAt) {
      b.revertedTickets += 1;
    }
  }

  const out: ModelEmpiricalStats[] = profiles.map((p) => {
    const b = ensureBucket(p.id);
    const firstPassRate = b.implementRuns > 0 ? b.firstPassCount / b.implementRuns : 0;
    const reviewPassRate = b.reviewRuns > 0 ? b.reviewApprovedCount / b.reviewRuns : 0;
    const revertRate = b.deliveredTickets > 0 ? b.revertedTickets / b.deliveredTickets : 0;
    const avgDurationMs = b.durationCount > 0 ? Math.round(b.durationTotalMs / b.durationCount) : 0;
    const avgCostUsd =
      b.costRunCount > 0 ? Math.round((b.totalCostUsd / b.costRunCount) * 10000) / 10000 : 0;
    const { compositeScore, coldStart } = computeCompositeModelScore({
      implementRuns: b.implementRuns,
      firstPassRate,
      reviewRuns: b.reviewRuns,
      reviewPassRate,
      deliveredTickets: b.deliveredTickets,
      revertRate,
      avgDurationMs,
      avgCostUsd,
    });
    return {
      profileId: p.id,
      profileName: p.name,
      engine: profileDriverEngine(p),
      kind: p.kind,
      implementRuns: b.implementRuns,
      implementCompleted: b.implementCompleted,
      firstPassCount: b.firstPassCount,
      firstPassRate: Math.round(firstPassRate * 1000) / 1000,
      reviewRuns: b.reviewRuns,
      reviewApprovedCount: b.reviewApprovedCount,
      reviewPassRate: Math.round(reviewPassRate * 1000) / 1000,
      deliveredTickets: b.deliveredTickets,
      revertedTickets: b.revertedTickets,
      revertRate: Math.round(revertRate * 1000) / 1000,
      avgDurationMs,
      avgCostUsd,
      totalCostUsd: Math.round(b.totalCostUsd * 10000) / 10000,
      compositeScore,
      coldStart,
      ...(b.lastUsedAt ? { lastUsedAt: b.lastUsedAt } : {}),
    };
  });

  // Sort proven high performers first, then cold-start profiles with some activity, then by compositeScore
  return out.sort((a, b) => {
    if (a.implementRuns + a.reviewRuns > 0 && b.implementRuns + b.reviewRuns === 0) return -1;
    if (a.implementRuns + a.reviewRuns === 0 && b.implementRuns + b.reviewRuns > 0) return 1;
    if (b.compositeScore !== a.compositeScore) return b.compositeScore - a.compositeScore;
    return b.implementRuns - a.implementRuns;
  });
}

/**
 * Order `auto` candidate pool using empirical stats (with cold-start protection)
 * and multimodal priority when image attachments are present.
 */
export function rankAutoPoolProfiles(
  pool: readonly ModelProfile[],
  statsByProfileId?: ReadonlyMap<string, Pick<ModelEmpiricalStats, "implementRuns" | "compositeScore">>,
  options?: { hasImages?: boolean },
): ModelProfile[] {
  if (pool.length <= 1) return [...pool];
  const indexed = pool.map((profile, originalIndex) => {
    const stat = statsByProfileId?.get(profile.id);
    const score = stat
      ? stat.implementRuns >= COLD_START_MIN_RUNS
        ? stat.compositeScore
        : COLD_START_EXPLORATION_SCORE
      : COLD_START_EXPLORATION_SCORE;
    const visionOk = options?.hasImages ? (isVisionCapableProfile(profile) ? 1 : 0) : 0;
    return { profile, originalIndex, score, visionOk };
  });

  indexed.sort((a, b) => {
    if (b.visionOk !== a.visionOk) return b.visionOk - a.visionOk;
    if (statsByProfileId && statsByProfileId.size > 0 && b.score !== a.score) {
      return b.score - a.score;
    }
    return a.originalIndex - b.originalIndex;
  });

  return indexed.map((item) => item.profile);
}
