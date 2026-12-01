import type { EnginePreference, OperatingMode, WorkerEngineId } from "./engine.ts";
import type { DeliveryChannel, PipelineTemplateId } from "./pipeline.ts";
import type { DeliveryGatePolicy } from "./review.ts";
import type { LifecycleHooksConfig, SandboxMode, SmokeCheckConfig, VerificationStrategy, VisualDiffMode } from "./verification.ts";

/** v1.8.0: 三档自治预设，展开为 mode / deliveryGatePolicy / sandboxMode 等字段。 */
export type AutonomyPreset = "guarded" | "smart" | "autonomous";

export interface SharedPlaybookRuleSpec {
  id?: string;
  rule: string;
  scopePaths?: string[];
  pinned?: boolean;
}

export interface RepoContractFile {
  version?: 1;
  autonomyPreset?: AutonomyPreset;
  defaultMode?: OperatingMode;
  defaultDeliveryChannel?: DeliveryChannel;
  defaultTemplate?: PipelineTemplateId;
  defaultTddMode?: boolean;
  deliveryGatePolicy?: DeliveryGatePolicy;
  riskThreshold?: number;
  sensitivePaths?: string[];
  verificationCommands?: string[];
  verificationStrategy?: VerificationStrategy;
  setupCommands?: string[];
  hooks?: LifecycleHooksConfig;
  smokeCheck?: SmokeCheckConfig;
  previewCommand?: string;
  sandboxMode?: SandboxMode;
  forbiddenPaths?: string[];
  conventions?: string;
  playbook?: SharedPlaybookRuleSpec[];
  blueprints?: TaskBlueprint[];
  /** v1.9.0 per-repo model role overrides ('inherit' / undefined falls back to global setup). */
  controlModelId?: string;
  implementModelId?: string;
  reviewModelId?: string;
  /** v1.9.0 compliance allowlist: when enforceModelAllowlist is true, ONLY these profile IDs may run on this repo. */
  enforceModelAllowlist?: boolean;
  allowedModelIds?: string[];
  /** v1.9.5 per-repo Skills & read-only MCP bridge controls. */
  skillsEnabled?: boolean;
  pinnedSkillIds?: string[];
  disabledSkillIds?: string[];
  mcpEnabled?: boolean;
  enabledMcpServerIds?: string[];
}

export interface TaskBlueprint {
  id: string;
  name: string;
  description: string;
  template: PipelineTemplateId;
  preferredEngine?: EnginePreference;
  tddMode?: boolean;
  allowedPaths?: string[];
  deliveryGatePolicy?: DeliveryGatePolicy;
  riskThreshold?: number;
  visualDiffMode?: VisualDiffMode;
  promptPrefix?: string;
  acceptanceCriteria?: string[];
  builtin?: boolean;
}

export interface RepoConfig {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: string;
  mode: OperatingMode;
  autonomyPreset?: AutonomyPreset;
  githubRepo?: string;
  /** GitLab namespace/project path (supports multi-level subgroups, e.g. 'team/sub/repo'). */
  gitlabProjectPath?: string;
  /** Base URL of the self-hosted or cloud GitLab instance (e.g. 'https://gitlab.internal.co'). */
  gitlabHostUrl?: string;
  defaultTemplate: PipelineTemplateId;
  defaultTddMode?: boolean;
  deliveryGatePolicy?: DeliveryGatePolicy;
  riskThreshold?: number;
  sensitivePaths?: string[];
  blueprints?: TaskBlueprint[];
  preferredImplementEngine: EnginePreference;
  preferredReviewEngine: WorkerEngineId;
  /** v1.9.0: Per-repo control model override ('heuristic' | ModelProfile id; undefined inherits global). */
  controlModelId?: string;
  /** v1.8.1+: ModelProfile id or 'auto' (undefined inherits global). */
  implementModelId?: string;
  reviewModelId?: string;
  /** v1.9.0: Strict compliance lock — when true, triage/implement/review/vision/fallback cannot leave allowedModelIds. */
  enforceModelAllowlist?: boolean;
  allowedModelIds?: string[];
  /** v1.9.5: Per-repo Skills & read-only Worker MCP controls. */
  skillsEnabled?: boolean;
  pinnedSkillIds?: string[];
  disabledSkillIds?: string[];
  mcpEnabled?: boolean;
  enabledMcpServerIds?: string[];
  fallbackEngines?: WorkerEngineId[];
  autoCleanupWorktree?: boolean;
  verificationCommands?: string[];
  verificationStrategy?: VerificationStrategy;
  setupCommands?: string[];
  hooks?: LifecycleHooksConfig;
  smokeCheck?: SmokeCheckConfig;
  previewCommand?: string;
  sandboxMode?: SandboxMode;
  forbiddenPaths?: string[];
  conventions?: string;
  contractSyncedHash?: string;
  contractSyncedAt?: string;
  defaultDeliveryChannel?: DeliveryChannel;
  maxConcurrentWorkers?: number;
  dailyBudgetUsd?: number;
  dailyBudgetOverrideUsd?: number;
  dailyBudgetOverrideDate?: string;
  createdAt: string;
  updatedAt: string;
}

export type StarterExampleCategory = "bug" | "feature" | "refactor" | "release";

export interface RepoStarterExample {
  id: string;
  category: StarterExampleCategory;
  labelZh: string;
  labelEn: string;
  promptZh: string;
  promptEn: string;
  scopePaths?: string[];
  suggestedVersion?: string;
}

export interface RepoStarterContext {
  repoId: string;
  repoName: string;
  stackSummary: string;
  currentVersion?: string;
  nextPatchVersion?: string;
  primaryTestCommand?: string;
  primaryBuildCommand?: string;
  samplePaths: string[];
  examples: RepoStarterExample[];
}
