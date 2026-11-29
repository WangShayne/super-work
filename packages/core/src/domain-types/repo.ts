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
  /** v1.8.1: ModelProfile id or auto. */
  implementModelId?: string;
  reviewModelId?: string;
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
