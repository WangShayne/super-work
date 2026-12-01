// v2.0.0 Domain Contracts — Cross-Repo Full-Stack Orchestration, Two-Way IM Bots & Pocket Command Center.

import type { PreviewSession } from "./system.ts";

// ============================================================================
// 1. Cross-Repo Full-Stack Orchestration (Workspace Groups, Contracts & Barriers)
// ============================================================================

export type WorkspaceGroupMemberRole = "upstream" | "downstream" | "shared_lib" | "peer";

export interface WorkspaceGroupMember {
  repoId: string;
  role: WorkspaceGroupMemberRole;
  /**
   * Optional environment variable templates injected when starting full-stack linked previews
   * or joint smoke checks (e.g. `{ "VITE_API_URL": "{{UPSTREAM_URL}}" }`).
   */
  envMap?: Record<string, string>;
}

export interface WorkspaceGroup {
  id: string;
  name: string;
  description?: string;
  members: WorkspaceGroupMember[];
  createdAt: string;
  updatedAt: string;
}

export type CrossRepoEndpointMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "WS"
  | "RPC"
  | "EXPORT";

export interface CrossRepoEndpointContract {
  method: CrossRepoEndpointMethod;
  pathOrSymbol: string;
  requestSchema?: string;
  responseSchema?: string;
  statusCodes?: number[];
}

export type CrossRepoExecutionStrategy =
  | "contract_first_parallel"
  | "compile_time_sequential";

export interface CrossRepoContractSpec {
  id: string;
  summary: string;
  executionStrategy: CrossRepoExecutionStrategy;
  upstreamRepoId: string;
  downstreamRepoIds: string[];
  endpoints: CrossRepoEndpointContract[];
  sharedNotes?: string;
  createdAt: string;
}

export interface CrossRepoContractDriftReport {
  checkedAt: string;
  upstreamTicketId: string;
  drifted: boolean;
  discoveredEndpoints: CrossRepoEndpointContract[];
  missingEndpoints: string[];
  unexpectedEndpoints: CrossRepoEndpointContract[];
  reconcilePrompt?: string;
}

export interface CompanionPrLink {
  ticketId: string;
  repoId: string;
  repoName: string;
  role?: WorkspaceGroupMemberRole;
  branchName?: string;
  prNumber?: number;
  prUrl?: string;
  mergeOrder: number;
}

export interface LinkedFullStackPreviewSession {
  id: string;
  barrierGroupId: string;
  upstreamTicketId: string;
  downstreamTicketId: string;
  upstreamPreview: PreviewSession;
  downstreamPreview: PreviewSession;
  injectedEnv: Record<string, string>;
  startedAt: string;
}

export interface BarrierGroupRevertResult {
  barrierGroupId: string;
  revertedTickets: Array<{
    ticketId: string;
    repoId: string;
    repoName: string;
    revertCommitSha: string;
  }>;
  skippedTickets: Array<{
    ticketId: string;
    repoId: string;
    reason: string;
  }>;
  revertedAt: string;
}

// ============================================================================
// 2. Zero-Public-IP Two-Way IM Channels & Message Bindings
// ============================================================================

export type ImBotPlatform = "telegram" | "feishu" | "slack";

export type ImTransportMode = "long_poll" | "websocket" | "webhook";

export interface ImChannelConfig {
  id: string;
  platform: ImBotPlatform;
  name: string;
  enabled: boolean;
  transport: ImTransportMode;
  /** Telegram Bot Token (`123456:ABC...`) or Slack Bot Token (`xoxb-...`). */
  botToken?: string;
  /** Slack App-Level Socket Token (`xapp-...`) or Feishu `appSecret`. */
  appToken?: string;
  /** Feishu App ID (`cli_...`). */
  appId?: string;
  /** Optional webhook verification secret / signing secret. */
  verificationToken?: string;
  /**
   * Security Fence: ONLY messages from sender/user IDs in this allowlist are executed.
   * Empty allowlist fails closed (all inbound commands are rejected and logged).
   */
  allowedSenderIds: string[];
  /** Default Chat ID / Open ID / Channel ID for outbound high-SNR push cards. */
  defaultTargetId?: string;
  /** Default repo ID (or `'__all__'` for cross-repo intake) when dispatching from IM. */
  defaultRepoId?: string;
  /** High-SNR 3-milestone push switches (never spams raw step logs). */
  pushOnNeedsYou: boolean;
  pushOnDelivered: boolean;
  pushOnBlocked: boolean;
  attachPreviewScreenshot: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicImChannelConfig
  extends Omit<ImChannelConfig, "botToken" | "appToken" | "verificationToken"> {
  hasBotToken: boolean;
  maskedBotToken?: string;
  hasAppToken: boolean;
  maskedAppToken?: string;
  hasVerificationToken: boolean;
}

export interface ImChannelRuntimeStatus {
  channelId: string;
  platform: ImBotPlatform;
  connected: boolean;
  transport: ImTransportMode;
  lastConnectedAt?: string;
  lastInboundAt?: string;
  lastOutboundAt?: string;
  lastError?: string;
}

export interface ImMessageBinding {
  key: string;
  channelId: string;
  platform: ImBotPlatform;
  chatId: string;
  messageId: string;
  ticketId?: string;
  inboxId?: string;
  barrierGroupId?: string;
  createdAt: string;
}

export type ImRoutedActionKind =
  | "intake"
  | "ask"
  | "status"
  | "inbox_resolve"
  | "live_steer"
  | "rework"
  | "blocked_sender"
  | "ignored";

export interface ImAuditLogEntry {
  id: string;
  channelId: string;
  platform: ImBotPlatform;
  senderId: string;
  senderName?: string;
  chatId: string;
  textExcerpt: string;
  allowed: boolean;
  routedAction: ImRoutedActionKind;
  ticketId?: string;
  inboxId?: string;
  detail?: string;
  timestamp: string;
}

// ============================================================================
// 3. Pocket Command Center (QR Pairing, Device Sessions & Network Boundary)
// ============================================================================

export interface PocketNetworkConfig {
  /**
   * When enabled, daemon accepts LAN / Tailscale connections while keeping `127.0.0.1`
   * loopback friction-free and strictly requiring a paired `PocketDeviceSession` token
   * on all non-loopback requests.
   */
  enabled: boolean;
  preferTailscale: boolean;
  customPublicUrl?: string;
}

export interface PocketCandidateEndpoint {
  label: string;
  kind: "tailscale" | "lan" | "custom" | "local";
  baseUrl: string;
  pairUrl: string;
  https?: boolean;
}

export interface PocketPairingChallenge {
  code: string;
  shortPin: string;
  qrSvg: string;
  pairUrl: string;
  candidateUrls: PocketCandidateEndpoint[];
  expiresAt: string;
}

export interface PocketDeviceSession {
  id: string;
  deviceName: string;
  userAgent?: string;
  /** SHA-256 hex digest of the bearer device token (raw token is never persisted). */
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string;
  lastIp?: string;
  revokedAt?: string;
}

export type PublicPocketDeviceSession = Omit<PocketDeviceSession, "tokenHash">;

export interface PocketStatusSummary {
  network: PocketNetworkConfig;
  listeningHost: string;
  listeningPort: number;
  httpsPort?: number;
  caCertAvailable?: boolean;
  caCertDownloadPath?: string;
  lanListenActive: boolean;
  needsDaemonReload: boolean;
  candidateEndpoints: Array<Omit<PocketCandidateEndpoint, "pairUrl">>;
  devices: PublicPocketDeviceSession[];
}
