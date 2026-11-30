export type OperatingMode = "off" | "observe" | "auto";

export type CliEngineId =
  | "claude"
  | "codex"
  | "opencode"
  | "gemini"
  | "dsh"
  | "grok"
  | "pi"
  | "qwen"
  | "aider"
  | "goose"
  | "kimi"
  | "cursor"
  | "custom";

export type WorkerEngineId = CliEngineId | "api" | "mock";

export type EnginePreference = WorkerEngineId | "auto";

export type TaskCategory = "ui" | "backend" | "refactor" | "test_ci" | "docs_chore";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type ApiWorkerPreset = "deepseek" | "openai" | "anthropic" | "custom";

export interface EngineModelProfile {
  model?: string;
  effort?: ReasoningEffort;
  baseUrl?: string;
  apiKey?: string;
}

export interface ApiWorkerProfile {
  preset: ApiWorkerPreset;
  baseUrl: string;
  model: string;
  apiKey?: string;
  effort?: ReasoningEffort;
}

// --- v1.8.1 Unified peer ModelProfile registry (CLI + API on equal footing) ---
export type ModelProfileKind = "cli" | "api";

export type ApiModelProtocol = "deepseek" | "openai" | "anthropic" | "ollama";

export interface ModelProfile {
  id: string;
  name: string;
  kind: ModelProfileKind;
  cliEngine?: CliEngineId;
  /** Executable binary name or absolute path when cliEngine === 'custom'. */
  cliCommand?: string;
  /** Space-separated argv template when cliEngine === 'custom' (supports {prompt}, {model}, {cwd}, {stage}). */
  cliArgsTemplate?: string;
  apiProtocol?: ApiModelProtocol;
  baseUrl?: string;
  model?: string;
  effort?: ReasoningEffort;
  apiKey?: string;
  /** When false the profile is excluded from Worker 'auto' routing but stays usable as controlModelId. */
  workerAutoPool: boolean;
  /** Optional explicit override indicating whether this profile natively accepts image inputs. */
  supportsVision?: boolean;
  enabled: boolean;
  builtinCli?: boolean;
}

/** v1.9.0 Empirical execution & quality metrics per ModelProfile (aggregated from SQLite stage_runs & tickets). */
export interface ModelEmpiricalStats {
  profileId: string;
  profileName: string;
  engine: WorkerEngineId;
  kind: ModelProfileKind;
  implementRuns: number;
  implementCompleted: number;
  firstPassCount: number;
  /** 0..1 ratio of implement stage completions that succeeded on attempt #1 without retries. */
  firstPassRate: number;
  reviewRuns: number;
  reviewApprovedCount: number;
  /** 0..1 ratio of review stage runs that completed with approval. */
  reviewPassRate: number;
  deliveredTickets: number;
  revertedTickets: number;
  /** 0..1 ratio of delivered tickets later reverted. */
  revertRate: number;
  avgDurationMs: number;
  avgCostUsd: number;
  totalCostUsd: number;
  /** Composite score 0..100 used for leaderboard ranking and auto-pool selection. */
  compositeScore: number;
  /** True when implementRuns < 3 (cold-start exploration protection active). */
  coldStart: boolean;
  lastUsedAt?: string;
}

/** v1.8.2 one entry from an upstream `/models` | `/model` listing. */
export interface DiscoveredModelItem {
  id: string;
  label?: string;
  ownedBy?: string;
}

export interface ModelDiscoveryResult {
  ok: boolean;
  models: DiscoveredModelItem[];
  endpoint?: string;
  latencyMs: number;
  message: string;
}

export type PublicModelProfile = Omit<ModelProfile, "apiKey"> & {
  hasApiKey: boolean;
  maskedApiKey?: string;
  ready: boolean;
  readyDetail?: string;
  /** True/false for CLI profiles scanned against the host PATH; undefined for API profiles. */
  installed?: boolean;
};

/** Profile with the raw apiKey replaced by presence flag + masked tail (safe for API responses). */
export type PublicEngineProfile<T extends { apiKey?: string }> = Omit<T, "apiKey"> & {
  hasApiKey: boolean;
  maskedApiKey?: string;
};

export type EngineHealthStatus = "healthy" | "tripped";

export type EngineHealthFailureKind =
  | "model_unsupported"
  | "tier_ineligible"
  | "auth_invalid"
  | "quota_exhausted"
  | "transient";

export interface EngineHealthRecord {
  engine: WorkerEngineId;
  status: EngineHealthStatus;
  failureKind?: EngineHealthFailureKind;
  reason?: string;
  trippedAt?: string;
  cooldownUntil?: string;
  consecutiveFailures: number;
  lastProbedAt?: string;
  updatedAt: string;
}

// --- Flight Recorder & Run Digest (Direction D) ---
