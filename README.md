<p align="center">
  <img src="./assets/logo.png" alt="super-work logo" width="120" height="120" />
</p>

<h1 align="center">super-work</h1>

<p align="center">
  <strong>Autonomous Software Engineering Orchestrator &amp; Local Super-Agent Command Center</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v0.4.0-6366F1?style=flat-square" alt="Version v0.4.0" />
  <img src="https://img.shields.io/badge/runtime-Bun_%3E%3D_1.3-18181B?style=flat-square&logo=bun" alt="Bun >= 1.3" />
  <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript Strict" />
  <img src="https://img.shields.io/badge/MCP-27_Tools-10B981?style=flat-square" alt="MCP 27 Tools" />
  <img src="https://img.shields.io/badge/Harness-CLI_%2B_API-8B5CF6?style=flat-square" alt="Dual-Harness CLI + API" />
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> · <a href="#60-second-quick-start">Quick Start</a> · <a href="./USAGE.md">Usage Guide</a> · <a href="./ARCHITECTURE.md">Architecture</a>
</p>

---

## Why `super-work`?

> **The bottleneck in AI-assisted engineering is no longer single-turn model intelligence — it is human attention bandwidth.**

Inspired by the DeepSeek Harness team's essay *"Exploring Super-agent Design: Towards a More Autonomous Agent System"*, **`super-work`** shifts developers from babysitting 3–5 interactive terminal tabs to acting as **boundary setters and outcome reviewers**. A lightweight always-on control plane routes work, enforces OS-sandboxed `git worktree` boundaries, runs deterministic verification gates, conducts heterogeneous cross-model reviews, and interrupts you **only** when a decision genuinely needs your judgment.

| Dimension | Multi-Tab Agent Babysitting | `super-work` Governed Autonomy |
| :--- | :--- | :--- |
| **Workspace safety** | Agents edit your working tree directly and collide | Pre-warmed `git worktree` pool (`< 100ms` claim) + immutable `Mandate` + macOS Seatbelt / Linux `bwrap` sandbox |
| **Model & cost strategy** | Locked into one vendor CLI or one API tool | **Dual-Harness Pool + Per-Repo Allowlist**: mix 12 built-in CLIs & HTTP APIs per role, with per-repo model overrides, compliance allowlists, and empirical leaderboard routing |
| **Quality assurance** | Self-reported "tests pass" claims | **Concurrent Gate + Blind Diff Review** + **Live Preview Pod 2.0 (Before/After pixel diff + red-box rework)** |
| **Human attention** | Constant prompt babysitting and raw log scrolling | **Interactive `Align First` Studio** + **Rich Context Intake** + **On-Demand Skills / Read-Only MCP Bridge** + **Needs You** inbox |
| **Delivery & rollback** | Manual branch juggling or risky direct pushes | Risk-scored **Outbox**, **Speculative Merge Train**, **GitHub PR & Private GitLab MR Full-Duplex Follow-Up**, lossless **Squash Release**, and **1-Click Revert** |

---

## Architecture — The Dual-Harness Model

`super-work` separates **deterministic outer governance** from **pluggable inner coding harnesses**, giving you deterministic safety ceilings without sacrificing native CLI coding quality or flat-rate subscription economics.

```mermaid
flowchart TB
  subgraph Surfaces["Entry Surfaces"]
    UI["Web Command Center (React + Tailwind v4)"]
    CLI["super-work CLI (super-work do)"]
    MCP["Zero-SDK MCP Server (27 Tools · HTTP + stdio)"]
    WH["Two-Way IM (Feishu WS / Telegram / Slack) · Pocket PWA"]
  end

  subgraph Outer["Outer Governance Harness (@super-work/core)"]
    Router["Smart Intake Router + Read-Only Repo Probes"]
    Sandbox["Isolated Git Worktree + Immutable Mandate + OS Sandbox"]
    Gates["Deterministic Gates (Impact Tests · Smoke · CDP Visual Diff)"]
    Review["Heterogeneous Cross-Review + Risk Scoring (0-100)"]
    Delivery["Transactional Outbox · Merge Train · Milestone Release · Boot Canary"]
  end

  subgraph Inner["Pluggable Inner Harnesses (@super-work/drivers)"]
    TrackCLI["Native CLI Harness: Claude Code · Codex · OpenCode · Gemini CLI"]
    TrackAPI["Built-in API Harness: DeepSeek · OpenAI · Anthropic · Local Ollama"]
  end

  Surfaces --> Router
  Router --> Sandbox
  Sandbox --> TrackCLI
  Sandbox --> TrackAPI
  TrackCLI --> Gates
  TrackAPI --> Gates
  Gates --> Review
  Review --> Delivery
```

---

## 60-Second Quick Start

### Prerequisites
- **[Bun](https://bun.sh)** `>= 1.3` and **`git`** (managed repositories need at least one initial commit / valid `HEAD`)
- *Optional coding engines*: any signed-in local CLI (`claude`, `codex`, `opencode`, `gemini`), any OpenAI / Anthropic / DeepSeek API key, or local `Ollama` (`gh` CLI optional for GitHub PRs & Releases)

### 1. Install, Build & Launch

```bash
git clone https://github.com/WangShayne/super-work.git
cd super-work

bun install
bun run build
bun run dev
# Daemon API + SSE: http://127.0.0.1:4318
# Web Command Center: http://localhost:5173
```

### 2. Zero-Config Onboarding
1. Open `http://localhost:5173` — the **Setup Wizard** scans your local CLIs and configures the optimal Control / Implement / Review setup in **one click** (`POST /api/setup/quick-start`).
2. Add any local Git repository — `super-work` **auto-detects** its name, base branch, stack (Bun / Node / Rust / Python / Go), and verification commands (`POST /api/repos/detect`).

### 3. Dispatch Your First Requirement

Type a goal directly into the Web **Hero Composer**, or run from your terminal:

```bash
# Dispatch an autonomous task with explicit path scope
super-work do "Add a /healthz endpoint with latency metrics scope:packages/server/**"

# Preview the Smart Intake execution plan without creating a ticket
super-work do "Refactor auth middleware into composable guards" --preview

# Block and stream progress until verified & delivered
super-work do "Fix dark-mode contrast in Settings header" --wait

# Attach work to a versioned release milestone
super-work do "Add CSV export to telemetry digest" --milestone v0.5.0
```

---

## Core Capabilities

### 1. Consumer-Simple Surface, Align-First, Live Preview & Rich-Context Command Center
- **Home Workspace**:
  - **Interactive Align Studio (`Align First`)**: Click **Align** before dispatching ambiguous or high-leverage requirements to run a 1–3 round repo-probed clarification interview (`<= 3` focused questions per round, or 1-click **Aligned, Run Now** at any point), synthesizing an `AlignedSpecContract` that locks `Mandate.allowedPaths`.
  - **Rich-Context Hero Composer & On-Demand Skills Pill**: Paste/drag/upload UI screenshots (native vision pass-through + automatic vision digest fallback for text-only models), `@` fuzzy repository file/directory autocomplete, automatic GitHub / private GitLab Issue·PR·MR URL resolution, an on-demand **Skills** selector pill, repo-aware starter pills, and the `Guarded` / `Smart` / `Autonomous` dial.
  - **Multi-Project Bar & Needs You Inbox**: Instant switching between `All Projects` and individual repos; every human interruption maps to **Approve**, **Answer**, or **Unblock** (with embedded 1-click Live Preview and Rich Context attachments directly in sign-off cards).
  - **Live Work & SSE Replay**: Running missions show a live elapsed timer, structured step headlines, and an expandable inline **Live** console backed by a server-side per-ticket SSE replay buffer (`GET /api/events`) and monotonic `eventRevision` sync.
- **DeepDive Drawer & Live Preview Pod 2.0**: Phase-aware live execution cockpit with inline top-of-drawer decision & aligned-spec cards, **zero-config Live Preview Pod 2.0** (auto-detected Vite/Vue/React/Next/Nuxt/Astro/static preview commands, Desktop/Tablet/Mobile viewport switcher, 15m idle auto-sleep, on-demand **Before/After CDP pixel diff**, and **`<canvas>` Red-Box Annotation Rework**), per-file Diff Studio + **Review Basket**, **Stage Checkpoints**, and a Rich-Context **Live Steer** bar.
- **History & Collapsible Engine Room**: Release & ticket timelines, interactive Swimlane + SVG **DAG Studio**, Settings Essentials, `⌘K` **Chief-of-Staff** Q&A, and an expandable **Developer / Engine Room**.

### 2. Unified Model Pool, Per-Repo Compliance Lock & Empirical Leaderboard
- **12 Mainstream CLIs & HTTP APIs as Equal Peers**: Built-in support for 12 coding CLIs (`claude`, `codex`, `opencode`, `gemini`, `dsh`, `grok`, `pi`, `qwen`, `aider`, `goose`, `kimi`, `cursor` + `custom` CLI template) alongside HTTP APIs (`DeepSeek`, `OpenAI-compatible`, `Anthropic-compatible`, `Ollama`).
- **Per-Repo Model Overrides & Strict Allowlist Fence**: Override Control / Implement / Review models per repository and optionally enable **Strict Model Allowlist Lock** to hard-fence commercial/private repos from unapproved public models across triage, coding, review, vision digest, and fallback.
- **Empirical Performance Leaderboard & Adaptive Routing**: Aggregates real SQLite `StageRun` first-pass gate rates, median duration, average cost, and breaker trips (`All Projects` vs `Current Repo`; `< 3` runs keep neutral cold-start protection before feeding `auto` pool weighting).

### 3. Warm Worktree Pool, Concurrent Gate+Review & Defense-in-Depth Isolation
- **Pre-Warmed `git worktree` Pool & Concurrent Gate + Blind Review**: Lazily pre-warms 1 symlinked & `setupCommands`-bootstrapped worktree per active repo (`< 100ms` claim via `git worktree move`); runs deterministic verification gates **in parallel** with heterogeneous diff review (`Promise.all`) — promoting straight to `rebase` when both pass or aborting review within `350ms` on gate failure to save tokens.
- **Immutable `Mandate` & OS Native Sandboxes**: Enforces `allowedPaths` and `forbiddenPaths` (`.env*`, `*.pem`, `*.key`, immutable `super-work.json`) via macOS `sandbox-exec` (Seatbelt) and Linux `bwrap`, plus `--tdd` read-only `lockedTestPaths` and 1-click **Expand Mandate & Continue**.
- **Multi-Layer Verification**: Impact-scoped static/unit gates (`impact_scoped`), ephemeral dynamic-port runtime **Smoke Gate** (`smokeCheck`), and zero-dependency **CDP Headless Browser + PNG Pixel Visual Diff Gate** (`browserCheck`).

### 4. Cross-Repo Full-Stack Orchestration, PR/MR Follow-Up & Self-Healing
- **Cross-Repo `WorkspaceGroup` & Contract-First Parallel**: Group frontend, backend, and shared library repos into a full-stack workspace with `@repo:path` cross-repo autocomplete, **Contract-First Parallel** vs `shared_lib` sequential scheduling, automatic upstream contract drift reconciliation (`contract_drift_reconcile`), dual-worktree linked full-stack previews (`$SUPER_WORK_UPSTREAM_PORT`), coalesced atomic sign-off, and reverse-order `barrierGroupId` rollback.
- **Smart Requirement Intake**: Probes repository symbols and git history (`ReadOnlyRepoProber`) to route requests into a `lean` / `standard` `single_ticket`, a concurrent multi-package/cross-repo `epic_dag`, or a quantitative `goal_campaign` loop.
- **GitHub PR & Self-Hosted GitLab MR Full-Duplex Follow-Up**: Ingests GitHub inline diff review comments (`pulls/:number/comments`) and private GitLab MR notes, inline diff `discussions`, and failed CI job trace tails; `super-work`-owned PRs/MRs auto-fix up to 3 rounds, while external human PRs/MRs take over safely (fetching remote branches on demand) **only** when `@super-work` is explicitly mentioned.
- **Scheduled `Routines` & Adaptive Watchdog 2.0**: Silent Cron patrols with zero ticket spam when clean, tiered engine circuit breakers (15m transient vs 24h persistent quota/auth cooldowns), and a **3-Way Semantic Conflict Resolver**.

### 5. Risk-Scored Delivery, 1-Click Release & Boot Canary
- **Deterministic Risk Gate (`0–100`)**: Scores diff size, `sensitivePaths`, symbol fan-out, visual delta, and retries before queuing into the **Transactional Outbox** (`local_merge` or `push_and_create_pr`) and **Speculative Parallel Merge Train** (up to 3 stacked slots with automatic bisection and **1-Click Safe Revert** via `git revert -m 1`).
- **Milestone Waves & Direct Release**: Orchestrate multi-wave backlogs (`direct_main` or single-signoff `milestone_branch`), or cut a **Direct Release** from base-branch commits — complete with bilingual Release Notes synthesis, tree-verified lossless **Squash**, annotated **Git Tag**, **Remote Push**, and optional **GitHub Release** right from the Home sign-off card.
- **Self-Hosting `BunSelfHostRunner`**: Merges into `super-work`'s own base branch build and boot a disposable **Boot Canary** on a random local port; once `/api/health` passes, active runs drain, SQLite WAL checkpoints, and the daemon hot-reloads cleanly (or auto-reverts on failure).

### 6. Compounding Repo Memory, On-Demand Skills & Dual-Layer MCP
- **Self-Cleaning Memory**: **Playbook** distills reusable engineering rules while auditing/pruning one-off approval noise (`playbook_hygiene`); **Episodic Casebook** indexes delivered solutions and flips reverted tickets into pitfall warnings via SQLite FTS5; **Golden Eval Suite** replays real tasks across engines in detached `eval-worktrees/`.
- **On-Demand `SKILL.md` Packs & Read-Only Worker MCP Bridge**: Auto-injects repo `AGENTS.md` / `CLAUDE.md` guidelines and dynamically matches `<= 2` relevant `SKILL.md` packs per task across `.agents/skills`, `.claude/skills`, and `~/.agents/skills`; includes 1-click scan/import of local Claude / Cursor / Codex MCP configs (blocking `super-work` self-loops, masking secrets, and enforcing `readOnlyFilter: true` by default to block mutation tools) bridged across `ApiWorkerDriver` and `ClaudeCodeDriver`.
- **Pocket Command Center PWA & Outbound Two-Way IM**: Zero-SDK outbound WebSocket / long-polling adapters for **Feishu (`pbbp2.Frame`)**, **Telegram (`getUpdates`)**, and **Slack Socket Mode** (no public domain or NAT port forwarding needed), with quote-reply approvals/live-steer, photo intake, high-SNR milestone cards, QR/6-digit PIN device pairing (Tailscale & LAN auto-discovery + SHA-256 device tokens), and a single-port `:4318` mobile preview reverse proxy with touch red-box rework.
- **Ecosystem Native**: Dependency-free outer **MCP JSON-RPC 2.0 Server** (`GET/POST /api/mcp` + `super-work mcp` stdio bridge) with **27 tools & 3 resources**, plus HMAC-verified GitHub webhooks, ChatOps callbacks, macOS notifications, and crawler-safe mobile approval links.

---

## Autonomy Presets

Choose how much authority to delegate per repository from the Hero Composer toolbar:

| Preset | Mode & Gate Policy | When `super-work` Interrupts You | Best For |
| :--- | :--- | :--- | :--- |
| **Guarded** (`受控`) | `auto` + `always_signoff` | Pauses before **every** merge/PR delivery (plus blockers) | Critical repos, onboarding a new codebase |
| **Smart** (`智能`, default) | `auto` + `risk_gated` | Auto-ships verified low-risk work; asks on high-risk diffs or sensitive paths | Daily engineering — speed with guardrails |
| **Autonomous** (`全权`) | `auto` + `always_auto` | Ships end-to-end; pings **only** on real blockers (conflict, scope, budget) | Trusted test-covered repos, overnight runs |

---

## CLI & MCP Quick Reference

### Everyday CLI Commands

```bash
super-work do "<requirement>" [--preview] [--wait] [--milestone vX.Y.Z]
super-work status                              # Daemon, engine & queue snapshot
super-work inbox list                          # Pending human decisions
super-work inbox batch --low-risk --approve    # Batch-approve low-risk items
super-work steer <ticketId> "<instruction>"    # Mid-turn live redirection
super-work milestone list                      # Inspect active & released milestones
super-work milestone release <id> --bump --squash --tag --push
super-work ask "What is blocking delivery?"    # Read-only Chief-of-Staff probe
super-work doctor [--fix] [--prune-playbooks]  # System diagnostics & cleanup
super-work service install|start|stop|status   # macOS launchd / Linux systemd daemon
```

### Connect via MCP (Claude Code / Cursor / Antigravity)

```json
{
  "mcpServers": {
    "super-work": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/super-work/packages/cli/src/index.ts", "mcp"]
    }
  }
}
```

Or connect directly over Streamable HTTP at `http://127.0.0.1:4318/api/mcp`.

---

## Monorepo Layout & Development

```text
super-work/
├── assets/             # Brand mark (logo.png, vector logo.svg)
├── packages/
│   ├── core/           # @super-work/core    — Zero-UI orchestration kernel, Mandate, Memory, Watchdog, Outbox, MCP
│   ├── drivers/        # @super-work/drivers — bun:sqlite + FTS5, GitWorktreeProvider, OS Sandbox, CLI & API drivers
│   ├── server/         # @super-work/server  — Hono HTTP/SSE daemon, replay buffer, webhooks & static UI host
│   ├── cli/            # @super-work/cli     — First-class CLI client & stdio MCP bridge
│   └── web/            # @super-work/web     — React 19 + Vite + Tailwind v4 Command Center (zero core runtime bundle)
└── scripts/dev.ts      # Concurrent server + web development supervisor (supports exit-75 self-reload)
```

```bash
bun test              # Run full unit, SQLite/FTS5, Watchdog, E2E git worktree & API test suite
bun run typecheck     # Strict TypeScript check across all 5 packages
bun run build         # Production Vite bundle -> packages/web/dist (< 500 kB per chunk)
bun run setup         # Interactive terminal CLI scan & model setup
```

---

## Environment Variables (Optional)

No environment variables are required to start — `super-work` persists model profiles encrypted/masked in local SQLite via the Web Studio and falls back to `HeuristicControlLLM` when unconfigured. See [.env.example](./.env.example).

| Variable | Description |
| :--- | :--- |
| `DEEPSEEK_API_KEY` | Auto-seeds DeepSeek control-plane LLM (`https://api.deepseek.com/v1`, `deepseek-chat`). |
| `OPENAI_API_KEY` | Auto-seeds OpenAI control-plane LLM (`https://api.openai.com/v1`, `gpt-4o-mini`). |
| `SUPER_WORK_LLM_API_KEY` / `_BASE_URL` / `_MODEL` | Custom OpenAI-compatible control-plane endpoint, key, and model override. |
| `SUPER_WORK_ENABLE_CLI_LLM=1` | Allows control-plane fallback to tool-less local `claude -p --tools ""` when no API key is set. |
| `SUPER_WORK_DATA_DIR` | Storage root for `super-work.db`, Spill artifacts, and `worktrees/` (default: `./.super-work`). |
| `PORT` / `HOST` | HTTP/SSE bind port & host (default: `127.0.0.1:4318`; non-loopback requires `SUPER_WORK_TOKEN`). |
| `SUPER_WORK_TOKEN` | Bearer / query token protecting all `/api/*` REST, MCP, and SSE routes. |
| `GITHUB_WEBHOOK_SECRET` / `SUPER_WORK_ACTION_SECRET` | HMAC secrets for `POST /api/webhooks/github` and signed mobile approval cards (`/api/webhooks/action`). |

---

## REST & SSE API Overview

| Domain | Key Endpoints |
| :--- | :--- |
| **Intake, Align & Rich Context** | `POST /api/intake`, `POST /api/intake/preview`, `POST /api/specs/align`, `GET /api/repos/:id/files`, `POST /api/context/resolve-link`, `POST /api/specs/clarify`, `POST /api/chief/ask`, `POST /api/triggers` |
| **Tickets & Execution** | `GET/POST /api/tickets`, `GET /api/tickets/:id`, `POST /api/tickets/:id/{steer,message,deliver,revert,cancel}`, `POST /api/epics{/preview}` |
| **Review, Checkpoints & Live Preview** | `GET/POST /api/tickets/:id/review-comments`, `GET /api/tickets/:id/checkpoints`, `POST /api/tickets/:id/checkpoints/:cpId/restore`, `GET/POST/DELETE /api/previews`, `POST /api/tickets/:id/{visual-diff,visual-rework}` |
| **Inbox, Outbox & Merge Train** | `GET /api/inbox`, `POST /api/inbox/:id/resolve`, `POST /api/inbox/batch-resolve`, `GET /api/outbox`, `GET /api/merge-train`, `POST /api/merge-train/{flush,:id/eject}` |
| **Milestones, Campaigns & Routines** | `GET/POST /api/milestones`, `POST /api/milestones/:id/{release,cancel}`, `GET/POST /api/campaigns`, `GET/POST /api/routines`, `POST /api/routines/:id/run` |
| **Repos, Workspace Groups, Memory & Evals** | `GET/POST /api/repos`, `PATCH/DELETE /api/repos/:id`, `GET/POST/DELETE /api/workspace-groups*`, `GET /api/cross-repo/files`, `POST /api/barriers/:groupId/{linked-preview,revert}`, `GET/POST/DELETE /api/gitlab-connections`, `GET /api/memory/search`, `GET/POST /api/evals/{cases,run}` |
| **Models, Skills/MCP & Telemetry** | `GET /api/health`, `GET /api/setup/status`, `POST /api/setup/{quick-start,scan,configure,test-model,models}`, `GET /api/skills`, `GET/POST/PATCH/DELETE /api/setup/mcp-servers*`, `GET /api/system/leaderboard`, `GET/POST /api/system/{doctor,doctor/fix,engines,backups,reload}`, `GET /api/metrics`, `GET /api/digest` |
| **Pocket PWA, Two-Way IM, MCP & Stream** | `GET /api/events` (SSE), `GET/POST /api/mcp`, `GET/POST/PATCH/DELETE /api/im/channels*`, `GET /api/pocket/{status,network}`, `POST /api/pocket/{pair,pair/exchange}`, `DELETE /api/pocket/devices/:id`, `ALL /api/previews/:id/proxy/*`, `POST /api/webhooks/{github,gitlab,chatops}` |

---

## Documentation

- **User & Workflow Guide**: [USAGE.md](./USAGE.md) · [USAGE.zh-CN.md](./USAGE.zh-CN.md)
- **Architecture, Contracts & Release Evolution**: [ARCHITECTURE.md](./ARCHITECTURE.md) · [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md)
- **Engineering Guardrails & Repo Standards**: [AGENTS.md](./AGENTS.md)
