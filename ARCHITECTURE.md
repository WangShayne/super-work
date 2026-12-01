<p align="center">
  <strong>English</strong> · <a href="./ARCHITECTURE.zh-CN.md">简体中文</a> · <a href="./README.md">README</a> · <a href="./USAGE.md">Usage Guide</a>
</p>

# `super-work` Architecture & Core Contracts

Grounded in the DeepSeek Harness team's essay *"Exploring Super-agent Design: Towards a More Autonomous Agent System"*, this document specifies the Dual-Harness architecture, ticket state machine, core invariants, and milestone evolution of `super-work` (`v0.5.1`).

> **Design Axiom**: The primary bottleneck in AI-assisted engineering is **human attention bandwidth**, not single-turn LLM intelligence. `super-work` decouples persistent lightweight governance/triage from sandboxed coding execution, gating every external side effect through deterministic verification and an idempotent `Transactional Outbox`.

---

## Table of Contents

1. [System Topology — Dual-Harness Architecture](#1-system-topology--dual-harness-architecture)
2. [Ticket Stage Pipeline State Machine](#2-ticket-stage-pipeline-state-machine)
3. [Core Architectural Contracts](#3-core-architectural-contracts)
4. [Milestone Evolution Log (`v0.1.0` → `v0.5.1`)](#4-milestone-evolution-log-v010--v051)

---

## 1. System Topology — Dual-Harness Architecture

```mermaid
flowchart TB
    subgraph Surfaces["Entry Surfaces & Clients"]
        WebUI["Web Command Center (@super-work/web)"]
        CLI["CLI & stdio Bridge (@super-work/cli)"]
        MCP["Native MCP Server (27 Tools · 3 Resources)"]
        HooksIn["GhCliPollingSource + Signed GitHub / ChatOps Webhooks"]
    end

    subgraph Server["HTTP / SSE Daemon (@super-work/server)"]
        HonoApp["Hono REST Router + Auth Guard"]
        SSEBus["Filtered SSE Bus + Per-Ticket Replay Buffer"]
    end

    subgraph ControlPlane["Outer Governance Harness (@super-work/core)"]
        Intake["Smart Intake Router + Read-Only Repo Probes"]
        Registry["Unified Peer ModelProfile Pool & Role Bindings"]
        Scheduler["SuperWorkKernel · Epics · Campaigns · Milestones · Routines"]
        Watchdog["Adaptive Watchdog 2.0 + Tiered Engine Circuit Breaker"]
        RiskOutbox["Risk Gate (0-100) · OutboxProcessor · Speculative Merge Train"]
    end

    subgraph Storage["State & Tiered Memory (@super-work/drivers)"]
        SQLite["SqliteStateStore (bun:sqlite WAL + FTS5 + Hot Backup)"]
        Spill["FsArtifactStore (JSONL Transcripts · Diffs · PNG Captures)"]
    end

    subgraph ExecutionPlane["Pluggable Inner Harnesses (@super-work/drivers)"]
        Worktree["GitWorktreeProvider + OS Sandbox (Seatbelt / bwrap) + Gates"]
        CLITrack["Native CLI Harness: Claude · Codex · OpenCode · Gemini"]
        APITrack["Built-in API Harness: ApiWorkerDriver (DeepSeek / OpenAI / Anthropic / Ollama)"]
        DeliveryExec["GhOutboxExecutor + Milestone Release + BunSelfHostRunner Canary"]
    end

    Surfaces <--> HonoApp
    WebUI <--> SSEBus
    HonoApp <--> Intake
    HonoApp <--> Scheduler
    Scheduler <--> Registry
    Intake --> Scheduler
    Scheduler <--> SQLite
    Scheduler <--> Spill
    Scheduler --> Worktree
    Worktree --> CLITrack
    Worktree --> APITrack
    Watchdog -.->|"Stream / Diff / Quota Probes"| Worktree
    Watchdog -.->|"Extend / Hint / Switch / Escalate"| Scheduler
    Scheduler -->|"Verified & Rebased"| RiskOutbox
    RiskOutbox --> DeliveryExec
```

### Package Dependency Boundary
- **`@super-work/core`**: Pure TypeScript domain types, orchestration state machines, Mandate/Risk/Playbook evaluators, and JSON-RPC 2.0 MCP protocol (`0` UI or driver runtime dependencies; exports `./types` subpath for type-only consumers).
- **`@super-work/drivers`**: Concrete adapters (`SqliteStateStore`, `FsArtifactStore`, `GitWorktreeProvider`, `Seatbelt`/`bwrap` OS sandbox, CLI & HTTP Control-Plane LLMs, CLI & `ApiWorkerDriver` workers, `GhOutboxExecutor`, `BunSelfHostRunner`, `ServiceManager`).
- **`@super-work/server`**: Hono REST routes (`routes/*`), `LiveEventBuffer` SSE broadcaster, HMAC webhook endpoints, and static Web bundle host.
- **`@super-work/cli`**: Terminal client (`super-work do`, `inbox`, `steer`, `milestone`, `doctor`, `service`) and `super-work mcp` stdio transport.
- **`@super-work/web`**: React 19 + Vite + Tailwind v4 UI. Imports `@super-work/core/types` **type-only** (`devDependency`), ensuring zero Node/core runtime code enters browser chunks (all chunks `< 500 kB`).

---

## 2. Ticket Stage Pipeline State Machine

```mermaid
stateDiagram-v2
    [*] --> triaging: Trigger / Intake ingested
    triaging --> proposed: observe mode
    proposed --> queued: Inbox approved
    triaging --> queued: auto mode (disjoint Mandate)
    triaging --> waiting_deps: auto mode (overlapping Mandate or explicit dependsOn)

    waiting_deps --> queued: Upstream dependencies delivered
    waiting_deps --> needs_human: Upstream dependency failed / cancelled

    queued --> planning: standard / strict template
    queued --> spec_testing: fast + tddMode
    queued --> implementing: fast template

    planning --> awaiting_plan_approval: strict template gate
    awaiting_plan_approval --> queued: Plan approved
    planning --> queued: Advance to spec_test or implement
    planning --> needs_human: Worker clarification_request

    spec_testing --> queued: Failing spec tests locked -> implement

    implementing --> queued: Mandate + Gates green -> review or rebase
    implementing --> implementing: Mid-turn Live Steer (zero retry penalty)
    implementing --> queued: Gate failure / Watchdog INJECT_HINT or SWITCH_ENGINE
    implementing --> needs_human: Mandate violation / clarification / retries exhausted

    reviewing --> queued: Approved -> rebase
    reviewing --> queued: Blocker or major findings -> rework implement
    reviewing --> needs_human: Review retries exhausted

    rebasing --> outbox_pending: Rebase + Gates green -> Risk Gate / Outbox
    rebasing --> queued: 3-Way conflict self-heal retry
    rebasing --> needs_human: Conflict escalation (pre_rebase_conflict preserved)

    needs_human --> queued: Human decision / Expand Mandate / Thread instruction
    needs_human --> cancelled: Rejected or cancelled
    outbox_pending --> delivered: Local Merge / Merge Train / GitHub PR sent
    delivered --> [*]
    cancelled --> [*]
```

---

## 3. Core Architectural Contracts

### 3.1 Dual-Harness Execution, Per-Repo Compliance Lock & Empirical Leaderboard
Defined in [model-registry.ts](./packages/core/src/model-registry.ts), [model-leaderboard.ts](./packages/core/src/model-leaderboard.ts), [control-plane-symmetric.ts](./packages/drivers/src/llm/control-plane-symmetric.ts), [api-worker-driver.ts](./packages/drivers/src/workers/api-worker-driver.ts), and [model-discovery.ts](./packages/drivers/src/llm/model-discovery.ts):
- 12 built-in coding CLIs (`claude`, `codex`, `opencode`, `gemini`, `dsh`, `grok`, `pi`, `qwen`, `aider`, `goose`, `kimi`, `cursor` + `custom`) and HTTP models (`deepseek`, `openai`, `anthropic`, `ollama`) are equal peer **`ModelProfile`** entries in `SystemSetupConfig.modelProfiles`.
- Any ready `ModelProfile` can serve global or per-repo overrides (`RepoConfig.controlModelId` / `implementModelId` / `reviewModelId`); enabling `enforceModelAllowlist: true` hard-fences triage, coding, review, vision digest, and fallback strictly to `allowedModelIds` (escalating safely to `needs_human` if none are ready).
- SQLite-backed `ModelEmpiricalStats` (`GET /api/system/leaderboard`) protects `< 3` runs with a neutral cold-start score (`72`) and weights `auto` pool selection by first-pass gate rate, speed, cost, and breaker penalties once `>= 3` runs accumulate.
- Raw API keys and GitLab tokens live only in server SQLite (`PublicModelProfile` masks secrets); Workers never receive or execute `git push`, `gh pr create`, or release `git tag` instructions.

### 3.2 Immutable `Mandate`, Warm Worktree Pool & OS Sandboxes
Defined in [mandate.ts](./packages/core/src/mandate.ts), [git-warm-pool.ts](./packages/drivers/src/workspace/git-warm-pool.ts), and [os-sandbox.ts](./packages/drivers/src/sandbox/os-sandbox.ts):
- **Pre-dispatch Scope Serialization & Warm Pool**: `mandateScopesOverlap(a, b)` serializes overlapping tickets via `dependsOn` (`waiting_deps`); `GitWarmWorktreePool` lazily maintains 1 symlinked & `setupCommands`-bootstrapped worktree per active repo under `<dataDir>/warm-worktrees/<repoId>`, claiming it in `< 100 ms` via `git worktree move` and replenishing asynchronously (purged cleanly on `DELETE /api/repos/:id`).
- **OS-Level & Post-Turn Guardrails**: macOS `sandbox-exec` (Seatbelt) and Linux `bwrap` confine writes to the active worktree, lock `IMMUTABLE_REPO_PATHS` (`super-work.json`) and TDD `lockedTestPaths` read-only, scrub secret env vars, and preserve `localhost:*` loopback in `balanced` mode (`strict` disables network during gates). Post-turn `validateChangedFilesAgainstMandate` immediately reverts `forbiddenViolations` while quarantining ordinary `scopeViolations` in-place for zero-reburn `expandMandate` approval.

### 3.3 Interactive Align Studio, Rich-Context Smart Intake & Full-Duplex PR/MR Follow-Up
Defined in [align-studio.ts](./packages/core/src/align-studio.ts), [spec-align-coordinator.ts](./packages/core/src/kernel/spec-align-coordinator.ts), [intake.ts](./packages/core/src/intake.ts), [rich-context.ts](./packages/core/src/rich-context.ts), [repo-context-resolver.ts](./packages/drivers/src/workspace/repo-context-resolver.ts), [gh-cli-source.ts](./packages/drivers/src/sources/gh-cli-source.ts), and [gitlab-source.ts](./packages/drivers/src/sources/gitlab-source.ts):
- **Interactive Align Studio (`Align First`)**: `POST /api/specs/align` combines read-only repo probes with a 1–3 round progressive clarification loop (`<= 3` questions per round, finalizable anytime) to synthesize an `AlignedSpecContract` persisted on `Ticket.inlineMemory.alignedSpec` and automatically narrow `Mandate.allowedPaths`.
- **Multimodal & `@file` Context**: Supports screenshot uploads (`<dataDir>/artifacts/context-uploads/`; `auto` prioritizes vision-capable profiles while pinned text-only profiles invoke an allowlist-compliant `VisionDigest` fallback), `@file/dir` fuzzy search merged into `Mandate.allowedPaths`, and automatic GitHub / self-hosted GitLab Issue·PR·MR URL resolution (`POST /api/context/resolve-link`).
- **Unified Routing & PR/MR Full-Duplex**: Two-layer read-only probes + `POST /api/intake` route requests into `lean`/`standard` `single_ticket`, `epic_dag`, or `goal_campaign`; GitHub and private GitLab triggers ingest top-level comments, inline diff review threads, and failed CI job trace tails — auto-reworking `super-work`-owned PRs/MRs (capped at 3 rounds) while taking over external human PRs/MRs (fetching remote branches on demand) **only** on explicit `@super-work` mention.

### 3.4 Normalized `WorkerDriver` Stream, On-Demand Skills, Read-Only MCP Bridge & Live Steer
Defined in [ports.ts](./packages/core/src/ports.ts), [skill-matcher.ts](./packages/core/src/skill-matcher.ts), [worker-mcp-safety.ts](./packages/core/src/worker-mcp-safety.ts), [worker-mcp-client.ts](./packages/drivers/src/mcp/worker-mcp-client.ts), [live-event-buffer.ts](./packages/server/src/live-event-buffer.ts), and [liveStream.ts](./packages/web/src/utils/liveStream.ts):
- Drivers emit normalized `WorkerStreamEvent` frames (`session_started`, `thought`, `tool_use`, `tool_result`, `text`, `usage`, `completed`, `error`), preserving native session IDs for zero-loss same-engine resume and synthesizing compact `InlineMemory` notes for cross-engine handover.
- **On-Demand Skills & Read-Only Worker MCP Bridge**: Injects repository `AGENTS.md`/`CLAUDE.md` guidelines plus `<= 2` dynamically matched `SKILL.md` packs (repo `.agents/skills` / `.claude/skills` prioritized over `~/.agents/skills`); external MCP servers imported from local Claude/Cursor/Codex configs block `super-work` self-loops, mask secrets at rest, enforce `readOnlyFilter: true` by default to block mutation tools, and bridge across `ApiWorkerDriver` and `ClaudeCodeDriver` (`--mcp-config` + `--allowedTools`).
- `LiveEventBuffer` keeps the last `60` meaningful execution events across `40` recent tickets (LRU) and replays matching events immediately after `GET /api/events` `connected` (honoring `repoId` and `ticketId` + child-subtask filters).
- `steerTicket` (`abort("live_steer")`) interrupts an active turn without incrementing `stageRetries` or tripping engine health, injects `[LIVE STEER]`, and resumes cleanly.

### 3.5 `Inline & Spill` Tiered Memory, Playbook Hygiene & Episodic Casebook
Defined in [memory.ts](./packages/core/src/memory.ts), [playbook-hygiene.ts](./packages/core/src/playbook-hygiene.ts), and [sqlite-state-store.ts](./packages/drivers/src/storage/sqlite-state-store.ts):
- **Inline vs Spill**: Tickets keep compact structured state inline while spilling full JSONL transcripts, unified diffs, verification logs, and PNG captures to `<dataDir>/artifacts/<ticketId>/`.
- **Hygiene-Governed Memory**: `evaluatePlaybookRuleHygiene` blocks one-off approval/ticket-ID noise from polluting `playbook_entries` (opt-in `saveToPlaybook: true`, auditable via `GET/POST /api/playbooks/hygiene`). Delivered tickets distill `CasebookEntry` records searchable via FTS5, automatically flipping to pitfall warnings if `git revert`ed.

### 3.6 Adaptive Watchdog 2.0 & Tiered Engine Circuit Breaker
Defined in [watchdog.ts](./packages/core/src/watchdog.ts) and [engine-health.ts](./packages/core/src/engine-health.ts):
- **Watchdog 2.0**: L1 zero-LLM probes monitor silence, repeated errors, diff oscillation, and budget burn (auto-extending timeouts when active progress is observed); L2 diagnosis triggers `CONTINUE`, `INJECT_HINT`, `SWITCH_ENGINE`, or `ESCALATE_HUMAN`.
- **Tiered Circuit Breaker**: Classifies failures into `15 min` transient cooldowns vs `24 h` persistent trips (`quota_exhausted`, `auth_invalid`, `model_unsupported`, `tier_ineligible`), preventing repeated dispatch onto broken engines while at least one healthy real engine remains.

### 3.7 Concurrent Gate+Review, Live Visual Signoff, Risk Scoring & Merge Train
Defined in [stage-concurrent-verify.ts](./packages/core/src/kernel/stage-concurrent-verify.ts), [preview-autodetect.ts](./packages/core/src/preview-autodetect.ts), [visual-diff-runner.ts](./packages/drivers/src/preview/visual-diff-runner.ts), [risk.ts](./packages/core/src/risk.ts), [merge-train.ts](./packages/core/src/merge-train.ts), and [conflict-resolver.ts](./packages/core/src/conflict-resolver.ts):
- **Concurrent Gate + Blind Review & Live Visual Signoff**: When `implement` precedes `review`, `runImplementGateAndConcurrentReviewOp` runs deterministic verification gates **in parallel** (`Promise.all`) with read-only heterogeneous diff review — advancing straight to `rebase` when both pass, aborting in-flight review within a `350 ms` grace window on gate failure to save tokens, and merging findings into a single rework prompt; paired with zero-config **Live Preview Pod 2.0** (auto-detected dev server commands on `$SUPER_WORK_PREVIEW_PORT`, 15m idle sleep, on-demand dual-worktree Before/After CDP pixel diff `POST /api/tickets/:id/visual-diff`, and red-box annotation rework `POST /api/tickets/:id/visual-rework`).
- **Risk Gate & Merge Train**: `evaluateTicketRisk` (`0–100`) gates `Transactional Outbox` entries under `AutonomyPreset` (`guarded` / `smart` / `autonomous`). `MergeTrain` takes a zero-overhead `Smart-Bypass` for single clean merges or speculatively stacks up to 3 `--no-ff` branches in `train-worktrees/`, bisecting failures while preserving per-ticket `git revert -m 1` SHAs.

### 3.8 Milestone Waves, Direct Squash Release & Self-Hosting Boot Canary
Defined in [milestone.ts](./packages/core/src/milestone.ts), [milestone-coordinator.ts](./packages/core/src/kernel/milestone-coordinator.ts), [git-milestone-release.ts](./packages/drivers/src/workspace/git-milestone-release.ts), and [self-host-coordinator.ts](./packages/core/src/kernel/self-host-coordinator.ts):
- **Wave & Direct Release**: `createMilestoneOp` schedules multi-item backlogs across non-overlapping topological waves (`direct_main` or zero-mid-signoff `milestone_branch`), **or**—when `targetVersion` is set with empty or pure release-housekeeping requirements (`isPureReleaseHousekeepingRequirement`)—transitions straight to `ready_to_release` with a `milestone_ready` Inbox card (`cancelMilestoneOp` / `POST /api/milestones/:id/cancel` cancels cleanly).
- **Lossless Squash, Tag & Push**: `executeMilestoneReleaseImpl` pre-checks clean working trees, existing local tags, and `gh auth status` before any Git mutation; in `direct_main` mode, `squashReleaseCommit` collapses unpushed `origin/<baseBranch>..HEAD` commits into a single commit verified for 100% `HEAD^{tree}` parity before tagging (`v<version>`), pushing, and optionally creating a GitHub Release.
- **Boot Canary Self-Reload**: Whenever a merge or milestone release updates `super-work`'s own `baseBranch`, `BunSelfHostRunner` builds and boots an ephemeral canary (`SUPER_WORK_CANARY_MODE=1`) probing `/api/health`; on pass it drains active turns, checkpoints SQLite WAL, and exits `75` for supervisor respawn — or automatically `git revert`s broken commits on failure.

---

## 4. Milestone Evolution Log (`v0.1.0` → `v0.5.1`)

> See [AGENTS.md](./AGENTS.md) for versioning and domain-naming guardrails: commits are strictly decoupled from release tags, `v0.x.y` increments sequentially without skipping numbers, and all source/test files are named by domain responsibility.

- **`v0.1.0` (Foundational Dual-Harness Kernel & Sandboxed Governance)**: Decoupled Outer Governance Harness (`@super-work/core`) from Pluggable Inner Coding Harnesses (`@super-work/drivers`); shipped isolated `git worktree` sandboxes (`Mandate` + macOS Seatbelt / Linux `bwrap`), `0–100` risk-scored `Transactional Outbox` (`--no-ff` local merge + `git revert -m 1` & GitHub PR loops), 3-Way Semantic Conflict Resolver, Line-Anchored Review Studio, Playbook / FTS5 Casebook memory, and zero-SDK Native MCP Server.
- **`v0.2.0` (Agentic Probes, Boot Canary, Speculative Merge Train & Milestone Waves)**: Added two-layer `ReadOnlyRepoProber`, `POST /api/intake` Smart Router, `BunSelfHostRunner` Boot Canary self-reload (auto-revert on failure), Speculative Parallel `MergeTrain`, metric-driven `GoalCampaign` loops, topological `Milestone` waves + lossless Squash release, Playbook hygiene auditing, and tiered 15m/24h engine circuit breakers + Watchdog 2.0 (**27 native MCP tools**).
- **`v0.3.0` (Super-Agent Command Center, 12-CLI + API Model Pool & Multi-Project GitLab)**: Introduced the 3-space Web Command Center (`Guarded / Smart / Autonomous` dial & `Approve / Answer / Unblock` inbox taxonomy), unified peer `ModelProfile` registry across 12 coding CLIs and HTTP APIs (`/models` live discovery + per-run relay env), `LiveEventBuffer` SSE replay, `ProjectCapsuleBar`, and shared self-hosted GitLab connections.
- **`v0.4.0` (Rich Context, Concurrent Gate+Review, Align Studio, Live Preview Pod 2.0 & Skills/Read-Only MCP Bridge)**: Shipped multimodal screenshot/`@file`/Issue·PR·MR Rich Context intake, `< 100 ms` pre-warmed worktrees + `Promise.all` concurrent gate & blind diff review, per-repo model allowlist compliance locks & empirical leaderboard, full-duplex GitHub/GitLab inline review follow-up, 1–3 round **Align First** studio, zero-config Live Preview Pod 2.0 (Before/After pixel diff + red-box visual rework), and on-demand `SKILL.md` matching + read-only Worker MCP bridge.
- **`v0.5.0` (Cross-Repo Full-Stack Orchestration, Pocket PWA & Two-Way IM)**: Added `All Projects` + named `WorkspaceGroup` cross-repo orchestration (`@repo:path` search, Contract-First Parallel execution + drift reconciliation, dual-worktree linked full-stack previews, unified cross-repo sign-off cards, Companion PR/MR links, and 1-click reverse-order atomic barrier revert); zero-public-IP two-way IM bots (Feishu `pbbp2` WebSocket, Telegram long-polling, Slack Socket Mode with strict `allowedSenderIds`, quote-reply routing, and high-SNR screenshot cards); plus one-time SVG QR pairing, loopback-friendly / non-loopback-fenced Pocket access, `:4318` single-port preview reverse proxy, and mobile thumb-nav PWA.
- **`v0.5.1` (Android WebAPK Standalone PWA Install, Local-CA HTTPS `:4319`, ISO 18004 QR & Pairing Polish)**: Added WebAPK-compliant `192x192` / `512x512` PNG icons (separate `any` & `maskable` entries) and `/sw.js` app-shell Service Worker; added automatic persistent local Root CA (`/api/pocket/ca.crt`) + `<=365`-day LAN/Tailscale IP SAN leaf TLS listener on `:4319` with cross-origin token/cookie handoff; fixed `qr-svg.ts` ISO/IEC 18004 MSB→LSB Format Information bits and dark-module reservation; eliminated the post-`?pairCode=` 401 modal race and added automatic SSE reconnect upon token exchange.
