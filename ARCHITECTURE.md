<p align="center">
  <strong>English</strong> · <a href="./ARCHITECTURE.zh-CN.md">简体中文</a> · <a href="./README.md">README</a> · <a href="./USAGE.md">Usage Guide</a>
</p>

# `super-work` Architecture & Core Contracts

Grounded in the DeepSeek Harness team's essay *"Exploring Super-agent Design: Towards a More Autonomous Agent System"*, this document specifies the Dual-Harness architecture, ticket state machine, core invariants, and release evolution of `super-work` (`v1.9.5`).

> **Design Axiom**: The primary bottleneck in AI-assisted engineering is **human attention bandwidth**, not single-turn LLM intelligence. `super-work` decouples persistent lightweight governance/triage from sandboxed coding execution, gating every external side effect through deterministic verification and an idempotent `Transactional Outbox`.

---

## Table of Contents

1. [System Topology — Dual-Harness Architecture](#1-system-topology--dual-harness-architecture)
2. [Ticket Stage Pipeline State Machine](#2-ticket-stage-pipeline-state-machine)
3. [Core Architectural Contracts](#3-core-architectural-contracts)
4. [Release Evolution Log (`v0.4` → `v1.9.5`)](#4-release-evolution-log-v04--v195)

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

## 4. Release Evolution Log (`v0.4` → `v1.9.5`)

- **`v0.4.0 – v0.9.0` (Foundational Kernel & Ecosystem)**: Dual-channel `Transactional Outbox` (`--no-ff` `local_merge` + `git revert -m 1` & GitHub PR follow-up loops), `super-work.json` repo contracts, self-evolving Playbook & FTS5 Casebook, Routines, Arena Duel, Adaptive Epic Re-plan, OS Seatbelt/`bwrap` sandboxes, CDP visual gates, Stage Checkpoints, Interactive DAG Studio, HMAC Webhooks, and zero-SDK Native MCP Server.
- **`v1.0.0` (GA Modularization & Review Studio)**: Decomposed kernel subdomains into `packages/core/src/kernel/*` coordinators; shipped `0–100` `evaluateTicketRisk` gate, Line-Anchored Review Studio (`ticket_review_comments`), 3-Way Semantic Conflict Resolver, `StageSpan` waterfalls, `SystemDoctor`, `VACUUM INTO` backups, and Task Blueprints.
- **`v1.1.0` (Agentic Control Plane & Golden Evals)**: Added two-layer `ReadOnlyRepoProber`, `⌘K` Chief-of-Staff (`POST /api/chief/ask`), batch Inbox triage, mid-turn `Live Steer`, structured `[ASK_HUMAN]` clarification, `StageToolProfile` telemetry, Golden Eval replay (`eval-worktrees/`), atomic DB restore, and Knowledge Bundles (**19 MCP tools**).
- **`v1.2.0` (Goal Campaigns, Merge Train & OS Service)**: Three-layer storage/kernel/server split; metric-driven `GoalCampaign` loops with monotonic rollback; Speculative Parallel `MergeTrain` + Cross-Repo Release Barrier; immutable `super-work.json` + deterministic lifecycle hooks; `launchd` / `systemd --user` `ServiceManager` (**21 MCP tools**).
- **`v1.3.0` (Self-Hosting Canary, Smart Intake & `GeminiCliDriver`)**: Unified `POST /api/intake` router, `BunSelfHostRunner` Boot Canary + WAL drain + exit-`75` hot reload (auto-revert on failure), `GeminiCliDriver`, monorepo worktree symlinks, and non-starving Outbox claims (**23 MCP tools**).
- **`v1.4.0` (Milestone Waves, Scoped Gates & Flight Recorder)**: Impact-scoped verification gate, topological `Milestone` wave scheduler + bilingual Release Notes synthesizer, surgical symbol/line context + Hotspot Radar, and SQLite Flight Recorder + Run Digest (**25 MCP tools**).
- **`v1.5.0` (Milestone Staging Branch & Lossless Squash)**: Added `integrationMode: "milestone_branch"` (`super-work/milestone/<id>`), tree-verified `squashReleaseCommit`, Engine Circuit Breaker (`GET/POST /api/system/engines`), Spillover Shield, and Released History archive (**26 MCP tools**).
- **`v1.6.0` (Playbook Hygiene, Gate Reuse KPIs & GitHub Release)**: Added `evaluatePlaybookRuleHygiene` + `manage_playbook_hygiene`, explicit opt-in `saveToPlaybook`, rebase gate-reuse & resilience KPIs in Flight Recorder, deterministic `quota_exhausted` classification, and pre-validated `createGithubRelease` (**27 MCP tools**).
- **`v1.7.0` (Tiered Breaker, Watchdog 2.0 KPIs & `@super-work/core/types`)**: Tiered 15m transient vs 24h persistent engine breaker, Milestone Boot Canary, Safe-Refactor auto-guards, Watchdog 2.0 extension & flake-retry digest counters, and zero-runtime `@super-work/core/types` Web isolation.
- **`v1.8.0` (Super-Agent First — Consumer Surface, Pro Engine)**: Single-bar `HeaderBar`, 3 spaces (`Home` / `History` / `Settings` + collapsible `Engine Room`), `Guarded / Smart / Autonomous` (`AutonomyPreset`) dial, 1-click Zero-Config Setup & repo auto-detect, `Approve / Answer / Unblock` verb taxonomy, and `super-work do` CLI.
- **`v1.8.1` (Unified Peer Model Pool & Symmetric Drivers)**: Unified CLI & API `ModelProfile` registry (`ModelRegistryStudio`), bidirectional symmetric Control-Plane & `ApiWorkerDriver` execution, per-CLI custom relay injection, `POST /api/setup/test-model`, safe profile deletion (`deleteModelProfileIds`), and per-task `preferredModelId` pinning.
- **`v1.8.2` (Dual-Harness Clarity, Smart Recipes & `/models` Discovery)**: Role-First `ModelRoleBoard`, 1-click Smart Recipes, pure `modelAdvisor` Anti-Pattern Advisor, progressive CLI relay disclosure, and live upstream `/models` & `/model` discovery (`POST /api/setup/models`, `FetchedModelPicker`).
- **`v1.8.3` (Toggleable Starters, Live Execution Feed & Direct Self-Hosted Release)**: Pure `starterComposer` toggle/cancel/switch state machine, server `LiveEventBuffer` SSE replay on connect, structured `liveStream` parser + inline `MissionRow` & `StreamTab` `LiveExecutionFeed` (phase-aware status badge + inline top-of-drawer `NeedsYouCard`), Router/Worker `git push` Mandate guardrails, 0-item / pure-housekeeping **Direct Release Milestones**, `POST /api/milestones/:id/cancel`, Home `NeedsYouCard` release controls, and `direct_main` `origin/<base>` lossless Squash.
- **`v1.8.4` (Autonomous Release, Remote Verify/Clone & Post-Push Issue Close)**: Folder browser (`PathPickerField`) + authenticated remote verify/clone/pull (`RemoteRepoPanel`), autonomous patch release coordinator, and automatic Issue closing strictly gated on confirmed remote `git push`.
- **`v1.8.5` (Multi-Project Command Center, 12 Mainstream CLIs, Private GitLab & Lean Fast-Track)**: Multi-project `ProjectCapsuleBar` (`All Projects` overview + auto lockfile `node_modules` bootstrap), project-derived starter example pills (`GET /api/repos/:id/starter-context`), 12 built-in coding CLIs (`claude`, `codex`, `opencode`, `gemini`, `dsh`, `grok`, `pi`, `qwen`, `aider`, `goose`, `kimi`, `cursor`) + `custom` CLI template, shared self-hosted GitLab connections (subgroup clone/pull, Issue polling, `POST /api/webhooks/gitlab`, MR & post-push Issue close), `lean` fast-track pipeline (`implement -> review -> rebase`), SSE reconnect/monotonic `eventRevision` sync fixes, and safe `DELETE /api/repos/:id`.
- **`v1.9.0` (Rich Context Intake, Concurrent Gate+Review & Warm Pool, Per-Repo Compliance Lock & Leaderboard, Full-Duplex PR/MR Follow-Up)**: Multimodal Rich Context across `HeroComposer`, `DeepDiveDrawer` `SteerBar`, and `NeedsYouCard` (screenshot paste/drop/upload with vision pass-through + allowlist-safe `VisionDigest` fallback, `@file/dir` fuzzy autocomplete merged into `Mandate.allowedPaths`, and GitHub/GitLab Issue·PR·MR URL resolution), Phase-2 Execution Speedup (concurrent `implement` deterministic gate + heterogeneous diff blind review with `350 ms` fast-fail abort and direct `rebase` promotion, plus 1 lazily pre-warmed `warm-worktrees/<repoId>` claimed in `< 100 ms`), Per-Repo Model Policy + Strict Model Allowlist Lock (`enforceModelAllowlist`) + SQLite Empirical Engine Leaderboard (`GET /api/system/leaderboard`, adaptive `auto` weighting after `>= 3` runs), and GitHub inline review + private GitLab MR/CI full-duplex follow-up (`@super-work` mention takeover for external PRs/MRs).
- **`v1.9.5` (Interactive Align Studio, Live Preview Pod 2.0 & Red-Box Visual Rework, On-Demand Skills & Read-Only Worker MCP Bridge)**: Explicit **Align First** progressive clarification studio (`POST /api/specs/align`, 1–3 adaptive repo-probed rounds synthesizing `AlignedSpecContract` on `Ticket.inlineMemory.alignedSpec` and locking `Mandate.allowedPaths`), zero-config **Live Preview Pod 2.0 & Visual Rework** (auto-detected Vite/Vue/React/Next/Nuxt/Astro/Monorepo Web/static preview commands, 15m idle auto-sleep, embedded Desktop/Tablet/Mobile viewport switcher across `DeepDiveDrawer` & `NeedsYouCard`, on-demand dual-worktree Before/After CDP pixel diff `POST /api/tickets/:id/visual-diff`, and HTML5 `<canvas>` red-box annotation rework `POST /api/tickets/:id/visual-rework`), plus **On-Demand `SKILL.md` Matching & Read-Only Worker MCP Bridge** (auto-injects repo `AGENTS.md`/`CLAUDE.md` + `<= 2` matched `SKILL.md` packs; 1-click scan/import of local Claude/Cursor/Codex MCP configs with `super-work` self-loop protection, masked secrets, default `readOnlyFilter` mutation blocking, and dual-track bridging into `ApiWorkerDriver` & `ClaudeCodeDriver`).
