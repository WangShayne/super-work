// v1.8.1 Unified peer ModelProfile registry — pure, browser-safe (no node:* imports).
import type {
  ApiModelProtocol,
  ApiWorkerPreset,
  ApiWorkerProfile,
  CliEngineId,
  EngineModelProfile,
  EnginePreference,
  ModelEmpiricalStats,
  ModelProfile,
  PublicModelProfile,
  WorkerEngineId,
} from "./domain-types/engine.ts";
import type { StageKind } from "./domain-types/pipeline.ts";
import type { RepoConfig } from "./domain-types/repo.ts";
import type { CliScanReport, SystemSetupConfig } from "./domain-types/system.ts";
import type { Ticket } from "./domain-types/ticket.ts";

export const BUILTIN_CLI_PROFILE_IDS = [
  "cli_claude",
  "cli_codex",
  "cli_opencode",
  "cli_gemini",
  "cli_dsh",
  "cli_grok",
  "cli_pi",
  "cli_qwen",
  "cli_aider",
  "cli_goose",
  "cli_kimi",
  "cli_cursor",
] as const;

const BUILTIN_CLI_META: ReadonlyArray<{ id: string; engine: CliEngineId; name: string }> = [
  { id: "cli_claude", engine: "claude", name: "Claude Code" },
  { id: "cli_codex", engine: "codex", name: "Codex CLI" },
  { id: "cli_opencode", engine: "opencode", name: "OpenCode" },
  { id: "cli_gemini", engine: "gemini", name: "Gemini CLI" },
  { id: "cli_dsh", engine: "dsh", name: "DeepSeek Harness" },
  { id: "cli_grok", engine: "grok", name: "Grok Build" },
  { id: "cli_pi", engine: "pi", name: "Pi Agent" },
  { id: "cli_qwen", engine: "qwen", name: "Qwen Code" },
  { id: "cli_aider", engine: "aider", name: "Aider" },
  { id: "cli_goose", engine: "goose", name: "Goose" },
  { id: "cli_kimi", engine: "kimi", name: "Kimi CLI" },
  { id: "cli_cursor", engine: "cursor", name: "Cursor Agent" },
];

export const LEGACY_API_WORKER_PROFILE_ID = "api_worker_default";

const DEFAULT_MODELS: Record<ApiModelProtocol, string> = {
  deepseek: "deepseek-chat",
  openai: "gpt-4o-mini",
  anthropic: "claude-sonnet-4-5",
  ollama: "llama3.1",
};

export function protocolDefaultBaseUrl(protocol: ApiModelProtocol): string {
  switch (protocol) {
    case "deepseek":
      return "https://api.deepseek.com/v1";
    case "openai":
      return "https://api.openai.com/v1";
    case "anthropic":
      return "https://api.anthropic.com";
    case "ollama":
      return "http://localhost:11434/v1";
  }
}

export function protocolDefaultModel(protocol: ApiModelProtocol): string {
  return DEFAULT_MODELS[protocol];
}

export function mapProtocolToApiPreset(protocol: ApiModelProtocol): ApiWorkerPreset {
  return protocol === "ollama" ? "openai" : protocol;
}

export function isLocalModelEndpoint(baseUrl?: string): boolean {
  const raw = baseUrl?.trim();
  if (!raw) return false;
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "host.docker.internal"
  );
}

export function profileDriverEngine(profile: Pick<ModelProfile, "kind" | "cliEngine">): WorkerEngineId {
  return profile.kind === "cli" ? (profile.cliEngine ?? "claude") : "api";
}

const VISION_CLI_ENGINES = new Set<CliEngineId>([
  "claude",
  "codex",
  "gemini",
  "opencode",
  "qwen",
  "kimi",
  "cursor",
]);

/** True when a ModelProfile natively accepts image inputs (CLI multimodal or Vision API). */
export function isVisionCapableProfile(
  profile: Pick<ModelProfile, "kind" | "cliEngine" | "apiProtocol" | "model" | "supportsVision">,
): boolean {
  if (typeof profile.supportsVision === "boolean") return profile.supportsVision;
  if (profile.kind === "cli") {
    return VISION_CLI_ENGINES.has(profile.cliEngine ?? "claude");
  }
  const m = (profile.model ?? "").trim().toLowerCase();
  if (!m) return false;
  if (profile.apiProtocol === "deepseek") {
    return /\b(vl|vision)\b/.test(m);
  }
  if (profile.apiProtocol === "anthropic") {
    return true;
  }
  if (profile.apiProtocol === "ollama") {
    return /(llava|vl|vision|gemma3|minicpm-v|pixtral|moondream)/.test(m);
  }
  // OpenAI-compatible
  if (/(deepseek-chat|deepseek-reasoner|deepseek-coder|text-embedding|bge-|qwen2\.5-coder)/.test(m)) {
    return false;
  }
  return /(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|o1|o3|o4|claude|gemini|vl|vision|pixtral|omni)/.test(m);
}

/** True when a repository enforces a strict model compliance allowlist. */
export function isRepoAllowlistEnforced(
  repo?: Pick<RepoConfig, "enforceModelAllowlist" | "allowedModelIds"> | null,
): boolean {
  return Boolean(repo?.enforceModelAllowlist);
}

/**
 * Resolves the effective ControlPlane model id for a repository, respecting per-repo override
 * and strict compliance allowlist (falls back to offline 'heuristic' when global model is disallowed).
 */
export function resolveEffectiveControlModelId(
  repo: Pick<RepoConfig, "controlModelId" | "enforceModelAllowlist" | "allowedModelIds"> | null | undefined,
  setupConfig: SystemSetupConfig | null | undefined,
  scanReport?: CliScanReport | null,
): string {
  const profiles = setupConfig?.modelProfiles ?? [];
  const rawChoice = repo?.controlModelId?.trim() || setupConfig?.controlModelId?.trim() || "heuristic";
  if (!isRepoAllowlistEnforced(repo)) {
    return rawChoice;
  }
  if (rawChoice === "heuristic") return "heuristic";
  const allowed = new Set((repo?.allowedModelIds ?? []).map((s) => s.trim()).filter(Boolean));
  if (allowed.has(rawChoice)) {
    const p = profiles.find((item) => item.id === rawChoice && item.enabled !== false);
    if (p && evaluateModelProfileReadiness(p, scanReport).ready) {
      return rawChoice;
    }
  }
  const firstAllowedReady = profiles.find(
    (p) => allowed.has(p.id) && p.enabled !== false && evaluateModelProfileReadiness(p, scanReport).ready,
  );
  return firstAllowedReady?.id ?? "heuristic";
}

/** Same mask shape as the server's maskApiKey (first 3 + **** + last 4). */
export function maskModelApiKey(key?: string): string | undefined {
  const trimmed = key?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
}

type ReadinessInput = Pick<
  ModelProfile,
  "kind" | "cliEngine" | "cliCommand" | "apiProtocol" | "baseUrl" | "model" | "enabled"
> & {
  hasApiKey?: boolean;
  apiKey?: string;
};

export function evaluateModelProfileReadiness(
  profile: ReadinessInput,
  scanReport?: CliScanReport | null,
): { ready: boolean; detail: string; installed?: boolean } {
  if (profile.enabled === false) return { ready: false, detail: "disabled" };
  const hasKey = Boolean(profile.hasApiKey || profile.apiKey?.trim());
  if (profile.kind === "cli") {
    const engine = profile.cliEngine ?? "claude";
    if (engine === "custom") {
      const cmd = profile.cliCommand?.trim();
      if (!cmd) return { ready: false, detail: "cliCommand required", installed: false };
      return { ready: true, detail: `custom CLI (${cmd})`, installed: true };
    }
    const tool = scanReport?.tools.find((t) => t.id === engine);
    if (tool && !tool.installed) return { ready: false, detail: "CLI not installed", installed: false };
    if (hasKey) {
      return {
        ready: true,
        detail: profile.baseUrl?.trim() ? "CLI + custom relay" : "CLI + custom key",
        installed: tool ? true : undefined,
      };
    }
    if (tool) {
      const ready = tool.authenticated !== false;
      return {
        ready,
        detail: tool.authSummary || (ready ? "CLI ready" : "CLI not logged in"),
        installed: true,
      };
    }
    return { ready: true, detail: "CLI ready" };
  }
  if (!profile.baseUrl?.trim()) return { ready: false, detail: "baseUrl required" };
  if (!profile.model?.trim()) return { ready: false, detail: "model required" };
  if (hasKey || profile.apiProtocol === "ollama" || isLocalModelEndpoint(profile.baseUrl)) {
    return { ready: true, detail: hasKey ? "API key configured" : "keyless local endpoint" };
  }
  return { ready: false, detail: "API key required" };
}

export function toPublicModelProfile(
  profile: ModelProfile,
  scanReport?: CliScanReport | null,
): PublicModelProfile {
  const { apiKey, ...rest } = profile;
  const readiness = evaluateModelProfileReadiness(profile, scanReport);
  const masked = maskModelApiKey(apiKey);
  return {
    ...rest,
    hasApiKey: Boolean(apiKey?.trim()),
    ...(masked ? { maskedApiKey: masked } : {}),
    ready: readiness.ready,
    readyDetail: readiness.detail,
    ...(readiness.installed !== undefined ? { installed: readiness.installed } : {}),
  };
}

function cliProfileFromLegacy(
  meta: { id: string; engine: CliEngineId; name: string },
  legacy?: EngineModelProfile,
): ModelProfile {
  return {
    id: meta.id,
    name: meta.name,
    kind: "cli",
    cliEngine: meta.engine,
    ...(legacy?.baseUrl?.trim() ? { baseUrl: legacy.baseUrl.trim() } : {}),
    ...(legacy?.model?.trim() ? { model: legacy.model.trim() } : {}),
    ...(legacy?.effort ? { effort: legacy.effort } : {}),
    ...(legacy?.apiKey?.trim() ? { apiKey: legacy.apiKey.trim() } : {}),
    workerAutoPool: true,
    enabled: true,
    builtinCli: true,
  };
}

function legacyProtocol(preset: string): ApiModelProtocol {
  return preset === "deepseek" ? "deepseek" : preset === "anthropic" ? "anthropic" : "openai";
}

function sameEndpoint(a: ModelProfile, b: Pick<ModelProfile, "baseUrl" | "model" | "apiKey">): boolean {
  const norm = (u?: string) => (u ?? "").trim().replace(/\/+$/, "");
  return (
    a.kind === "api" &&
    norm(a.baseUrl) === norm(b.baseUrl) &&
    (a.model ?? "").trim() === (b.model ?? "").trim() &&
    (a.apiKey ?? "").trim() === (b.apiKey ?? "").trim()
  );
}

/**
 * Lossless, idempotent normalization: ensures the 4 builtin CLI profiles, migrates legacy
 * apiWorkerProfile / HTTP llmPreset into modelProfiles, and resolves the three role bindings.
 * Legacy fields are never dropped.
 */
export function normalizeSystemSetupConfig(
  raw: SystemSetupConfig | null | undefined,
  _scanReport?: CliScanReport | null,
): SystemSetupConfig {
  const base: SystemSetupConfig = raw ?? {
    initialized: false,
    llmPreset: "heuristic",
    llmBaseUrl: "",
    llmModel: "",
    preferredImplementEngine: "claude",
    preferredReviewEngine: "codex",
    updatedAt: new Date(0).toISOString(),
  };
  const profiles: ModelProfile[] = (base.modelProfiles ?? []).map((p) => ({ ...p }));
  const has = (id: string) => profiles.some((p) => p.id === id);

  const legacyByEngine: Partial<Record<CliEngineId, EngineModelProfile | undefined>> = {
    claude: base.claudeProfile,
    codex: base.codexProfile,
    opencode: base.opencodeProfile,
    gemini: base.geminiProfile,
  };
  const builtins: ModelProfile[] = [];
  for (const meta of BUILTIN_CLI_META) {
    if (!has(meta.id)) builtins.push(cliProfileFromLegacy(meta, legacyByEngine[meta.engine]));
  }
  profiles.unshift(...builtins);

  const api = base.apiWorkerProfile;
  if (api && !has(LEGACY_API_WORKER_PROFILE_ID)) {
    profiles.push({
      id: LEGACY_API_WORKER_PROFILE_ID,
      name: "API Worker",
      kind: "api",
      apiProtocol: legacyProtocol(api.preset),
      baseUrl: api.baseUrl,
      model: api.model,
      ...(api.effort ? { effort: api.effort } : {}),
      ...(api.apiKey?.trim() ? { apiKey: api.apiKey.trim() } : {}),
      workerAutoPool: true,
      enabled: true,
    });
  }

  let migratedLlmId: string | undefined;
  const preset = base.llmPreset;
  if (
    (preset === "deepseek" || preset === "openai" || preset === "custom") &&
    (base.llmApiKey?.trim() || base.llmBaseUrl?.trim())
  ) {
    const protocol = legacyProtocol(preset);
    const candidate = {
      baseUrl: base.llmBaseUrl.trim() || protocolDefaultBaseUrl(protocol),
      model: base.llmModel.trim() || protocolDefaultModel(protocol),
      apiKey: base.llmApiKey?.trim() || undefined,
    };
    const dup = profiles.find((p) => sameEndpoint(p, candidate));
    if (dup) {
      migratedLlmId = dup.id;
    } else {
      const id = `api_llm_${preset}`;
      migratedLlmId = id;
      if (!has(id)) {
        profiles.push({
          id,
          name: preset === "deepseek" ? "DeepSeek" : preset === "openai" ? "OpenAI" : "Custom LLM",
          kind: "api",
          apiProtocol: protocol,
          ...candidate,
          ...(base.llmEffort ? { effort: base.llmEffort } : {}),
          // lightweight control-plane model: opt out of Worker 'auto' pool by default
          workerAutoPool: false,
          enabled: true,
        });
      }
    }
  }

  const known = new Set(profiles.map((p) => p.id));
  const legacyControl =
    preset === "claude_cli" ? "cli_claude" : preset === "codex_cli" ? "cli_codex" : migratedLlmId;
  const control =
    base.controlModelId === "heuristic" || (base.controlModelId && known.has(base.controlModelId))
      ? base.controlModelId
      : legacyControl && known.has(legacyControl)
        ? legacyControl
        : "heuristic";
  const roleOrAuto = (id?: string) => (id && id !== "auto" && known.has(id) ? id : "auto");

  return {
    ...base,
    modelProfiles: profiles,
    controlModelId: control,
    implementModelId: roleOrAuto(base.implementModelId),
    reviewModelId: roleOrAuto(base.reviewModelId),
  };
}

/** Legacy-shaped view of an API ModelProfile (what ApiWorkerDriver consumes as its fallback profile). */
export function toApiWorkerProfile(p: ModelProfile): ApiWorkerProfile {
  const protocol = p.apiProtocol ?? "openai";
  return {
    preset: mapProtocolToApiPreset(protocol),
    baseUrl: p.baseUrl?.trim() || protocolDefaultBaseUrl(protocol),
    model: p.model?.trim() ?? "",
    ...(p.apiKey?.trim() ? { apiKey: p.apiKey.trim() } : {}),
    ...(p.effort ? { effort: p.effort } : {}),
  };
}

/**
 * First usable API worker config: the legacy apiWorkerProfile when it is ready, otherwise the first
 * enabled, ready `kind === 'api'` ModelProfile. Drives ApiWorkerDriver.isAvailable().
 */
export function pickUsableApiWorkerProfile(
  setupConfig: SystemSetupConfig | null | undefined,
): ApiWorkerProfile | undefined {
  const legacy = setupConfig?.apiWorkerProfile;
  if (
    legacy &&
    evaluateModelProfileReadiness({
      kind: "api",
      apiProtocol: legacy.preset === "anthropic" ? "anthropic" : "openai",
      baseUrl: legacy.baseUrl,
      model: legacy.model,
      apiKey: legacy.apiKey,
      enabled: true,
    }).ready
  ) {
    return legacy;
  }
  const profile = setupConfig?.modelProfiles?.find(
    (p) => p.kind === "api" && evaluateModelProfileReadiness(p).ready,
  );
  return profile ? toApiWorkerProfile(profile) : legacy;
}

/**
 * Turns a user-supplied preferredModelId into ticket fields. Unknown/disabled ids are still
 * persisted (the profile may be re-enabled later) but do not pin an engine.
 */
export function resolveModelPreference(
  setupConfig: SystemSetupConfig | null | undefined,
  rawId: string | undefined,
): { preferredModelId?: string; preferredEngine?: WorkerEngineId; activeModelId?: string } {
  const id = rawId?.trim();
  if (!id) return {};
  const profile = setupConfig?.modelProfiles?.find((p) => p.id === id && p.enabled !== false);
  return profile
    ? { preferredModelId: id, preferredEngine: profileDriverEngine(profile), activeModelId: id }
    : { preferredModelId: id };
}

/**
 * Live-steer engine/model fields: a model id pins its profile + engine; a bare engine choice
 * (including 'auto') clears any stale model pin; no choice at all leaves the ticket untouched.
 */
export function resolveSteerModelFields(
  setupConfig: SystemSetupConfig | null | undefined,
  input: { preferredEngine?: EnginePreference; preferredModelId?: string },
): {
  enginePref?: EnginePreference;
  modelFields: { preferredModelId?: string; activeModelId?: string } | null;
} {
  if (input.preferredModelId?.trim()) {
    const pref = resolveModelPreference(setupConfig, input.preferredModelId);
    return {
      enginePref: pref.preferredEngine ?? input.preferredEngine,
      modelFields: { preferredModelId: pref.preferredModelId, activeModelId: pref.activeModelId },
    };
  }
  return {
    enginePref: input.preferredEngine,
    modelFields:
      input.preferredEngine !== undefined ? { preferredModelId: undefined, activeModelId: undefined } : null,
  };
}

export interface StageModelSelectionInput {
  stage: StageKind;
  ticket: Pick<Ticket, "activeModelId" | "preferredModelId" | "failedEngines">;
  repo: Pick<
    RepoConfig,
    "implementModelId" | "reviewModelId" | "enforceModelAllowlist" | "allowedModelIds"
  >;
  setupConfig?: SystemSetupConfig | null;
  availableEngines: WorkerEngineId[];
  trippedEngines?: WorkerEngineId[];
  failedEngines?: WorkerEngineId[];
  /** ModelProfile id of the last completed implement run (review cross-check). */
  implementProfileId?: string;
  /** Engine used by the implementer when no profile id is known. */
  implementEngine?: WorkerEngineId;
  /** Engine chosen by the legacy path; returned when no profile applies. */
  legacyEngine?: WorkerEngineId;
  /** True when a concrete (non-'auto') legacy engine was requested; suppresses profile auto-pool. */
  explicitEngine?: boolean;
  scanReport?: CliScanReport | null;
  /** v1.9.0 Empirical leaderboard scores for adaptive auto-pool ranking (cold-start protected). */
  empiricalStats?: ReadonlyMap<string, Pick<ModelEmpiricalStats, "implementRuns" | "compositeScore">>;
  /** v1.9.0 True when task carries screenshot attachments (prioritizes multimodal profiles in auto mode). */
  hasImages?: boolean;
}

function archKey(p: ModelProfile): string {
  return p.kind === "cli" ? `cli:${p.cliEngine ?? "claude"}` : `api:${p.apiProtocol ?? "openai"}`;
}

function orderAutoCandidates(
  pool: readonly ModelProfile[],
  empiricalStats?: ReadonlyMap<string, Pick<ModelEmpiricalStats, "implementRuns" | "compositeScore">>,
  hasImages?: boolean,
): ModelProfile[] {
  if (pool.length <= 1) return [...pool];
  const indexed = pool.map((profile, idx) => {
    const stat = empiricalStats?.get(profile.id);
    const score = stat ? (stat.implementRuns >= 3 ? stat.compositeScore : 72) : 72;
    const visionOk = hasImages ? (isVisionCapableProfile(profile) ? 1 : 0) : 0;
    return { profile, idx, score, visionOk };
  });
  indexed.sort((a, b) => {
    if (b.visionOk !== a.visionOk) return b.visionOk - a.visionOk;
    if (empiricalStats && empiricalStats.size > 0 && b.score !== a.score) return b.score - a.score;
    return a.idx - b.idx;
  });
  return indexed.map((x) => x.profile);
}

/** Resolves {engine, profile?, blockedByAllowlist?}; profile is undefined when legacy path applies. */
export function resolveStageModelSelection(
  input: StageModelSelectionInput,
): { engine: WorkerEngineId; profile?: ModelProfile; blockedByAllowlist?: boolean } {
  const allProfiles = input.setupConfig?.modelProfiles ?? [];
  const fallback = input.legacyEngine ?? input.availableEngines[0] ?? "claude";
  const enforceAllowlist = isRepoAllowlistEnforced(input.repo);
  const allowedSet = enforceAllowlist
    ? new Set((input.repo.allowedModelIds ?? []).map((s) => s.trim()).filter(Boolean))
    : null;

  if (allProfiles.length === 0) {
    return enforceAllowlist ? { engine: fallback, blockedByAllowlist: true } : { engine: fallback };
  }

  const profiles = allowedSet ? allProfiles.filter((p) => allowedSet.has(p.id)) : allProfiles;
  if (enforceAllowlist && profiles.length === 0) {
    return { engine: fallback, blockedByAllowlist: true };
  }

  const byId = (id?: string) => (id ? profiles.find((p) => p.id === id && p.enabled !== false) : undefined);
  const isReview = input.stage === "review";
  const tripped = new Set(input.trippedEngines ?? []);
  const failed = new Set(input.failedEngines ?? input.ticket.failedEngines ?? []);
  const usable = (p: ModelProfile): boolean => {
    const eng = profileDriverEngine(p);
    return (
      input.availableEngines.includes(eng) &&
      !tripped.has(eng) &&
      !failed.has(eng) &&
      evaluateModelProfileReadiness(p, input.scanReport).ready
    );
  };
  const hit = (p: ModelProfile) => ({ engine: profileDriverEngine(p), profile: p });
  /** Explicit picks bypass workerAutoPool but still require usable readiness & non-tripped engine. */
  const pinned = (id?: string): ModelProfile | undefined => {
    const p = byId(id);
    if (!p) return undefined;
    const eng = profileDriverEngine(p);
    if (tripped.has(eng) || failed.has(eng)) return undefined;
    if (enforceAllowlist && !usable(p)) return undefined;
    return p;
  };

  if (!isReview) {
    const explicit = pinned(input.ticket.activeModelId ?? input.ticket.preferredModelId);
    if (explicit) return hit(explicit);
    const roleId = input.repo.implementModelId ?? input.setupConfig?.implementModelId;
    const role = roleId && roleId !== "auto" ? pinned(roleId) : undefined;
    if (role) return hit(role);
    if (enforceAllowlist) {
      const allowedPool = orderAutoCandidates(
        profiles.filter((p) => p.enabled !== false && usable(p)),
        input.empiricalStats,
        input.hasImages,
      );
      return allowedPool[0] ? hit(allowedPool[0]) : { engine: fallback, blockedByAllowlist: true };
    }
    if (roleId !== "auto") return { engine: fallback };
    const rawPool = profiles.filter((p) => p.enabled !== false && p.workerAutoPool !== false && usable(p));
    const pool = orderAutoCandidates(rawPool, input.empiricalStats, input.hasImages);
    // A concrete legacy engine preference narrows 'auto' to the profiles of that engine.
    const pick = input.explicitEngine ? pool.find((p) => profileDriverEngine(p) === fallback) : pool[0];
    return pick ? hit(pick) : { engine: fallback };
  }

  const roleId = input.repo.reviewModelId ?? input.setupConfig?.reviewModelId;
  const role = roleId && roleId !== "auto" ? pinned(roleId) : undefined;
  if (role) return hit(role);
  if (enforceAllowlist) {
    const allowedPool = orderAutoCandidates(
      profiles.filter((p) => p.enabled !== false && usable(p)),
      input.empiricalStats,
      false,
    );
    if (allowedPool.length === 0) return { engine: fallback, blockedByAllowlist: true };
    const implAllowed = allProfiles.find((p) => p.id === input.implementProfileId);
    const pickAllowed = implAllowed
      ? allowedPool.find((p) => archKey(p) !== archKey(implAllowed)) ??
        allowedPool.find((p) => p.id !== implAllowed.id) ??
        allowedPool[0]!
      : allowedPool[0]!;
    return hit(pickAllowed);
  }
  if (roleId !== "auto") return { engine: fallback };

  const rawPool = profiles.filter((p) => p.enabled !== false && p.workerAutoPool !== false && usable(p));
  const pool = orderAutoCandidates(rawPool, input.empiricalStats, false);
  if (pool.length === 0) return { engine: fallback };
  const impl = allProfiles.find((p) => p.id === input.implementProfileId);
  if (!impl) {
    const diffEngine = input.implementEngine
      ? pool.find((p) => profileDriverEngine(p) !== input.implementEngine)
      : undefined;
    return hit(diffEngine ?? pool[0]!);
  }
  const pick =
    pool.find((p) => archKey(p) !== archKey(impl)) ??
    pool.find((p) => p.id !== impl.id) ??
    pool[0]!;
  return hit(pick);
}
