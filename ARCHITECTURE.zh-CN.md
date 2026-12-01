<p align="center">
  <a href="./ARCHITECTURE.md">English</a> · <strong>简体中文</strong> · <a href="./README.zh-CN.md">README</a> · <a href="./USAGE.zh-CN.md">使用指南</a>
</p>

# `super-work` 架构设计与核心契约

基于 DeepSeek Harness 团队《*Super-agent 设计探索：迈向更自主的 Agent 系统*》的核心思想，本文档定义 `super-work`（`v0.5.1`）的双基座总体拓扑、工单阶段状态机、八大核心契约与里程碑演进脉络。

> **核心设计公理**：AI 辅助研发的主要瓶颈是**人类的注意力带宽**而非单轮模型推理能力。`super-work` 将常驻轻量的分诊监督控制面与沙箱隔离的编码执行面彻底解耦，所有外部写副作用均须通过确定性质量门禁与幂等的 `Transactional Outbox` 受控释放。

---

## 目录

1. [系统总体拓扑 —— 双基座（Dual-Harness）架构](#1-系统总体拓扑--双基座dual-harness架构)
2. [工单阶段流水线状态机](#2-工单阶段流水线状态机)
3. [八大核心架构契约](#3-八大核心架构契约)
4. [里程碑演进志（`v0.1.0` → `v0.5.1`）](#4-里程碑演进志v010--v051)

---

## 1. 系统总体拓扑 —— 双基座（Dual-Harness）架构

```mermaid
flowchart TB
    subgraph Surfaces["多端接入表面"]
        WebUI["Web 决策指挥舱 (@super-work/web)"]
        CLI["命令行与 stdio 桥接 (@super-work/cli)"]
        MCP["零外部 SDK 原生 MCP 服务 (27 工具 · 3 资源)"]
        HooksIn["GhCliPollingSource + 签名 GitHub / ChatOps Webhook"]
    end

    subgraph Server["HTTP / SSE 守护服务 (@super-work/server)"]
        HonoApp["Hono REST 路由与鉴权守卫"]
        SSEBus["过滤式 SSE 总线 + 按工单环形重放缓冲"]
    end

    subgraph ControlPlane["外层治理基座 (@super-work/core)"]
        Intake["Smart Intake 智能分诊 + 两层只读代码探针"]
        Registry["双轨平级 ModelProfile 模型池与三角色指派"]
        Scheduler["SuperWorkKernel · Epic · 目标战役 · 里程碑 · 自治巡航"]
        Watchdog["自适应 Watchdog 2.0 + 分级引擎熔断器"]
        RiskOutbox["确定性风险门禁 (0-100) · OutboxProcessor · 投机合并列车"]
    end

    subgraph Storage["状态与分层记忆 (@super-work/drivers)"]
        SQLite["SqliteStateStore (bun:sqlite WAL + FTS5 + 在线热备)"]
        Spill["FsArtifactStore (JSONL 轨迹 · Diff · PNG 视觉截图)"]
    end

    subgraph ExecutionPlane["可插拔内层编码基座 (@super-work/drivers)"]
        Worktree["GitWorktreeProvider + OS 硬沙箱 (Seatbelt / bwrap) + 多层门禁"]
        CLITrack["原厂 CLI 基座: Claude · Codex · OpenCode · Gemini"]
        APITrack["内置 API 基座: ApiWorkerDriver (DeepSeek / OpenAI / Anthropic / Ollama)"]
        DeliveryExec["GhOutboxExecutor + 里程碑无损发版 + BunSelfHostRunner 金丝雀"]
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
    Watchdog -.->|"流静默 / Diff 横跳 / 额度探针"| Worktree
    Watchdog -.->|"自适应延时 / 纠偏 / 换引擎 / 升级人工"| Scheduler
    Scheduler -->|"验证与 Rebase 通过"| RiskOutbox
    RiskOutbox --> DeliveryExec
```

### Monorepo 五包依赖边界
- **`@super-work/core`**：纯 TypeScript 领域类型、编排状态机、Mandate/风险/经验卫生评估器与原生 MCP JSON-RPC 2.0 协议（零 UI 与零具体驱动运行时依赖；通过 `./types` 子路径导出纯类型契约）。
- **`@super-work/drivers`**：六边形端口适配器实现（`SqliteStateStore`、`FsArtifactStore`、`GitWorktreeProvider`、macOS Seatbelt / Linux `bwrap` 原生沙箱、CLI 与 HTTP 控制面模型驱动、四大原厂 CLI Worker 与内置 `ApiWorkerDriver`、`GhOutboxExecutor`、`BunSelfHostRunner`、`ServiceManager`）。
- **`@super-work/server`**：模块化 Hono 路由（`routes/*`）、`LiveEventBuffer` SSE 回放总线、HMAC 签名 Webhook 端点及静态前端托管。
- **`@super-work/cli`**：命令行客户端（`super-work do`、`inbox`、`steer`、`milestone`、`doctor`、`service`）及 `super-work mcp` stdio 桥接器。
- **`@super-work/web`**：React 19 + Vite + Tailwind v4 前端指挥舱。仅通过 `devDependency` 以 `import type` 引用 `@super-work/core/types`，确保零 Node/core 运行时代码打入浏览器产物（所有 JS 分包均 `< 500 kB`）。

---

## 2. 工单阶段流水线状态机

```mermaid
stateDiagram-v2
    [*] --> triaging: Trigger / Intake 接入
    triaging --> proposed: observe 模式拟单
    proposed --> queued: 收件箱批准放行
    triaging --> queued: auto 模式 (作用域无交集)
    triaging --> waiting_deps: auto 模式 (Mandate 路径重叠或显式 dependsOn)

    waiting_deps --> queued: 前置依赖工单已交付
    waiting_deps --> needs_human: 前置依赖失败或取消

    queued --> planning: standard / strict 模板
    queued --> spec_testing: fast + tddMode
    queued --> implementing: fast 模板直通

    planning --> awaiting_plan_approval: strict 模板方案门禁
    awaiting_plan_approval --> queued: 人工批准方案
    planning --> queued: 推进至 spec_test 或 implement
    planning --> needs_human: Worker 发起 clarification_request

    spec_testing --> queued: 写入失败测试并加只读锁 -> implement

    implementing --> queued: Mandate + 门禁全绿 -> review 或 rebase
    implementing --> implementing: 回合中 Live Steer 实时纠偏 (零重试惩罚)
    implementing --> queued: 门禁打回自愈 / Watchdog 注入提示或切换引擎
    implementing --> needs_human: Mandate 越界 / 澄清提问 / 重试耗尽

    reviewing --> queued: 审查通过 -> rebase
    reviewing --> queued: 检出 blocker 或 major -> 携带意见回退 implement
    reviewing --> needs_human: 审查返工次数耗尽

    rebasing --> outbox_pending: Rebase + 门禁通过 -> 风险门禁 / Outbox
    rebasing --> queued: 3-Way 语义冲突自愈重试
    rebasing --> needs_human: 冲突升级人工 (保留 pre_rebase_conflict 快照)

    needs_human --> queued: 人工拍板 / 一键扩权 / Thread 追问续跑
    needs_human --> cancelled: 驳回或取消任务
    outbox_pending --> delivered: 本地合入 / 合并列车 / GitHub PR 投递完成
    delivered --> [*]
    cancelled --> [*]
```

---

## 3. 八大核心架构契约

### 3.1 双基座执行体系、按仓模型白名单与实战胜率榜单
实现于 [model-registry.ts](./packages/core/src/model-registry.ts)、[model-leaderboard.ts](./packages/core/src/model-leaderboard.ts)、[control-plane-symmetric.ts](./packages/drivers/src/llm/control-plane-symmetric.ts)、[api-worker-driver.ts](./packages/drivers/src/workers/api-worker-driver.ts) 与 [model-discovery.ts](./packages/drivers/src/llm/model-discovery.ts)：
- 12 款内置主流 CLI（`claude`、`codex`、`opencode`、`gemini`、`dsh`、`grok`、`pi`、`qwen`、`aider`、`goose`、`kimi`、`cursor` + `custom`）与直连 HTTP API（`deepseek`、`openai`、`anthropic`、`ollama`）在 `SystemSetupConfig.modelProfiles` 中共享完全平级的 `ModelProfile` 结构。
- 任一 `ready` 配置均可指派给全局或按仓覆盖（`RepoConfig.controlModelId` / `implementModelId` / `reviewModelId`）；当开启 `enforceModelAllowlist: true` 时，`filterRepoAllowedProfiles` 在控制分诊、编码、盲审、视觉摘要与故障回退全链路强制拦截白名单外模型，若无合规就绪模型则安全转入 `needs_human`。
- 本地 SQLite 聚合 `ModelEmpiricalStats` 实战榜单（`GET /api/system/leaderboard`），对 `< 3` 次运行启用中性冷启动保护分（`72`），`>= 3` 次运行按一次过门禁率、速度、花费与熔断惩罚对 `auto` 候选池动态加权排序。
- 原始 API Key 与 GitLab Token 仅落盘于服务端本地 SQLite（前端仅接收掩码态字段）；Worker 提示词严禁生成或执行 `git push`、`gh pr create` 或远端打标指令。

### 3.2 不可变 `Mandate`、预热工作树池与 OS 原生硬沙箱
实现于 [mandate.ts](./packages/core/src/mandate.ts)、[git-warm-pool.ts](./packages/drivers/src/workspace/git-warm-pool.ts) 与 [os-sandbox.ts](./packages/drivers/src/sandbox/os-sandbox.ts)：
- **派单前路径并发仲裁与热备池**：`mandateScopesOverlap(a, b)` 对路径重叠的活跃工单自动注入 `dependsOn`（`waiting_deps`）；`GitWarmWorktreePool` 在 `<dataDir>/warm-worktrees/<repoId>` 懒加载维护 1 个已完成依赖软链与 `setupCommands` 预热的热备树，工单启动时通过 `git worktree move` 在 `< 100 ms` 内秒级认领并在后台异步补池（删除仓库时同步清理）。
- **内核级硬沙箱与分级越界处理**：macOS `sandbox-exec`（Seatbelt）与 Linux `bwrap` 强制锁死当前 worktree 写权限，将 `IMMUTABLE_REPO_PATHS`（`super-work.json`）及 TDD `lockedTestPaths` 挂载为只读，脱敏敏感环境变量并在 `balanced` 模式保留 `localhost:*` 本地测试回环（`strict` 模式门禁彻底断网）。回合结束后 `validateChangedFilesAgainstMandate` 对敏感禁区立即回滚，对普通越界改动原地保留在工作树以支持收件箱 **「一键扩权并继续」** 免重烧 Token。

### 3.3 对话式先对齐、富上下文 Smart Intake 与 PR/MR 全双工跟单
实现于 [align-studio.ts](./packages/core/src/align-studio.ts)、[spec-align-coordinator.ts](./packages/core/src/kernel/spec-align-coordinator.ts)、[intake.ts](./packages/core/src/intake.ts)、[rich-context.ts](./packages/core/src/rich-context.ts)、[repo-context-resolver.ts](./packages/drivers/src/workspace/repo-context-resolver.ts)、[gh-cli-source.ts](./packages/drivers/src/sources/gh-cli-source.ts) 与 [gitlab-source.ts](./packages/drivers/src/sources/gitlab-source.ts)：
- **对话式「先对齐」规格锁定（Interactive Align Studio）**：`POST /api/specs/align` 结合只读探针开展 1–3 轮渐进式焦点澄清（每轮 `<= 3` 题，支持随时收口），合成 `AlignedSpecContract`（固化目标、非目标、验收准则与 `scopePaths`）写入 `Ticket.inlineMemory.alignedSpec` 并自动收敛 `Mandate.allowedPaths`。
- **富上下文与视觉自适应**：支持粘贴/上传截图（落盘 `<dataDir>/artifacts/context-uploads/`；`auto` 优先匹配视觉模型，显式纯文本模型自动调用合规白名单内视觉模型生成 `VisionDigest` 注入提示词）、`@文件/目录` 模糊检索并自动扩充 `Mandate.allowedPaths`，以及 GitHub / 私有 GitLab Issue·PR·MR URL 自动解析（`POST /api/context/resolve-link`）。
- **多尺度路由与全双工 PR/MR 跟单**：两层只读代码探针配合 `POST /api/intake` 将需求路由为 `lean`/`standard` 单工单、`epic_dag` 或 `goal_campaign`；GitHub 与私有 GitLab 触发器同时采集顶层评论、行级 Diff 评审线程及失败 CI 日志尾部——自建 PR/MR 自动唤醒返修（上限 3 轮），外部人工 PR/MR 仅在显式 `@super-work` 时按需 `git fetch` 远端分支接管。

### 3.4 归一化 `WorkerDriver` 事件流、Skills 按需挂载、只读 MCP 桥与实时纠偏
实现于 [ports.ts](./packages/core/src/ports.ts)、[skill-matcher.ts](./packages/core/src/skill-matcher.ts)、[worker-mcp-safety.ts](./packages/core/src/worker-mcp-safety.ts)、[worker-mcp-client.ts](./packages/drivers/src/mcp/worker-mcp-client.ts)、[live-event-buffer.ts](./packages/server/src/live-event-buffer.ts) 与 [liveStream.ts](./packages/web/src/utils/liveStream.ts)：
- 所有 Worker 统一输出 `WorkerStreamEvent` 流（`session_started`、`thought`、`tool_use`、`tool_result`、`text`、`usage`、`completed`、`error`）；同引擎通过 `nativeSessions` 原生续跑，跨引擎切换由 `MemoryManager` 提炼紧凑 `InlineMemory` 交接摘要。
- **Skills 按需挂载与只读 Worker MCP 桥**：任务执行前自动注入仓库 `AGENTS.md`/`CLAUDE.md`，并按需匹配 `<= 2` 个 `SKILL.md`（仓库 `.agents/skills` / `.claude/skills` 享优先权 + 全局 `~/.agents/skills`）；外部 MCP 支持一键扫描本机 Claude/Cursor/Codex 配置（强制阻断 `super-work` 自递归回路、脱敏密钥、默认开启 `readOnlyFilter: true` 硬拦截写工具），双轨桥接至 `ApiWorkerDriver` 与 `ClaudeCodeDriver`（`--mcp-config` + `--allowedTools`）。
- `LiveEventBuffer` 在服务端内存按工单维护环形缓冲（最近 `40` 个工单 × 每单 `60` 条关键事件，LRU 淘汰），客户端连接 `GET /api/events` 后立即按 `repoId` / `ticketId`（穿透子任务）重放近期轨迹，前端去重并 `100 ms` 防抖刷新。
- `steerTicket` 通过 `abort("live_steer")` 温和中止在途回合并注入 `[LIVE STEER]`，不累加 `stageRetries`、不触发引擎熔断，保留工作树与会话无缝续跑。

### 3.5 `Inline & Spill` 分层记忆、经验库卫生与历史判例召回
实现于 [memory.ts](./packages/core/src/memory.ts)、[playbook-hygiene.ts](./packages/core/src/playbook-hygiene.ts) 与 [sqlite-state-store.ts](./packages/drivers/src/storage/sqlite-state-store.ts)：
- **内联与溢出分离**：工单行内仅保留轻量结构化记忆，完整 JSONL 轨迹、Diff 补丁、测试日志与 PNG 截图落盘至 `<dataDir>/artifacts/<ticketId>/` 按需读取。
- **防污染经验与判例沉淀**：`evaluatePlaybookRuleHygiene` 拦截一次性审批口令与工单号噪声（收件箱备注需显式 `saveToPlaybook: true` 且通过卫生评估才写入）；已交付工单自动沉淀 FTS5 可检索的 `CasebookEntry`，一旦被 `git revert` 则自动翻转为反面避坑警示。

### 3.6 自适应 Watchdog 2.0 与分级引擎熔断器
实现于 [watchdog.ts](./packages/core/src/watchdog.ts) 与 [engine-health.ts](./packages/core/src/engine-health.ts)：
- **Watchdog 2.0**：L1 零成本探针监测流静默、连续同签名报错、Diff 往复振荡与空烧预算（检测到有效推进时自动延时并记录 `watchdog_extended`）；L2 语义诊断输出 `CONTINUE`、`INJECT_HINT`、`SWITCH_ENGINE` 或 `ESCALATE_HUMAN`。
- **分级熔断冷却**：瞬时网络/进程异常冷却 `15 分钟`，确定性持久异常（`quota_exhausted`、`auth_invalid`、`model_unsupported`、`tier_ineligible`）熔断 `24 小时` 并自动切备选健康引擎接力。

### 3.7 并发门禁+异构盲审、真机预览视觉签收、风险评分与投机合并列车
实现于 [stage-concurrent-verify.ts](./packages/core/src/kernel/stage-concurrent-verify.ts)、[preview-autodetect.ts](./packages/core/src/preview-autodetect.ts)、[visual-diff-runner.ts](./packages/drivers/src/preview/visual-diff-runner.ts)、[risk.ts](./packages/core/src/risk.ts)、[merge-train.ts](./packages/core/src/merge-train.ts) 与 [conflict-resolver.ts](./packages/core/src/conflict-resolver.ts)：
- **并发门禁与盲审 + 真机视觉签收**：当 `implement` 下一阶段为 `review` 时，`runImplementGateAndConcurrentReviewOp` 通过 `Promise.all` 并行跑确定性门禁与只读异构模型 Diff 盲审——双通过直接跃迁 `rebase`，门禁失败在 `350 ms` 宽限窗后立即 `abort` 在途盲审省 Token，双侧发现合并为单次返修指令；同时配备零配置 **Live Preview Pod 2.0**（自动探测前端开发命令并注入 `$SUPER_WORK_PREVIEW_PORT`、15 分钟闲置休眠、按需双工作树 Before/After CDP 像素级视觉对比 `POST /api/tickets/:id/visual-diff` 及红框标注重修 `POST /api/tickets/:id/visual-rework`）。
- **风险评分与合并列车**：`evaluateTicketRisk`（`0–100`）配合 `AutonomyPreset` 决定自动放行或转入 `outbox_signoff`；`MergeTrain` 对单笔干净合入启用 `Smart-Bypass` 直通，多笔并发时在 `train-worktrees/` 内最多叠加 3 槽位投机验证并二分剔除失败项，同时保留每单独立 `--no-ff` Merge SHA 支持一键 `git revert -m 1`。

### 3.8 里程碑波次编排、直接无损 Squash 发版与 Boot Canary 自举重载
实现于 [milestone.ts](./packages/core/src/milestone.ts)、[milestone-coordinator.ts](./packages/core/src/kernel/milestone-coordinator.ts)、[git-milestone-release.ts](./packages/drivers/src/workspace/git-milestone-release.ts) 与 [self-host-coordinator.ts](./packages/core/src/kernel/self-host-coordinator.ts)：
- **多波次与零工单直接发版**：`createMilestoneOp` 支持多需求拓扑波次推进（`direct_main` 或单次签收的 `milestone_branch`），也支持在填写 `targetVersion` 且需求为空或纯属发版收尾描述（`isPureReleaseHousekeepingRequirement`）时，直接生成 `ready_to_release` 里程碑与首页 `milestone_ready` 待拍板卡片（`POST /api/milestones/:id/cancel` 支持安全取消）。
- **树一致性无损 Squash、打标与推送**：`executeMilestoneReleaseImpl` 在修改任何 Git 历史前预检干净工作树、同名本地 Tag 是否存在以及 `gh auth status`；`direct_main` 模式下启用 `squashReleaseCommit` 时，自动将 `origin/<baseBranch>..HEAD` 所有未推送提交软重置压缩为单个发布提交，严格校验压缩前后 `HEAD^{tree}` SHA 100% 一致后再创建注释 Tag、推送远端并按需创建 GitHub Release。
- **Boot Canary 自举热重载**：每当改动合入或发版提交落入 `super-work` 自身主干，`BunSelfHostRunner` 自动编译并在随机端口以 `SUPER_WORK_CANARY_MODE=1` 冷启探活 `/api/health`；探活通过后排空在途任务、执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并以退出码 `75` 触发守护器秒级重启；若失败则自动 `git revert` 坏提交，确保在线守护进程永不掉线。

---

## 4. 里程碑演进志（`v0.1.0` → `v0.5.1`）

> 版本与模块命名规范见根目录 [AGENTS.md](./AGENTS.md)：日常提交与发版打 Tag 严格解耦，版本号沿 `v0.x.y` 连续递增不跳号，所有源码与测试均按业务领域职责命名。

- **`v0.1.0`（双基座编排内核与沙箱治理奠基）**：确立外层治理基座（`@super-work/core`）与内层编码基座（`@super-work/drivers`）解耦架构；落地隔离 `git worktree`、不可变 `Mandate` 与 macOS Seatbelt / Linux `bwrap` 硬沙箱、`0–100` 风险门禁、双通道 `Transactional Outbox`（`--no-ff` 本地合入 + 一键 `git revert -m 1` 与 GitHub PR 返修）、3-Way 语义冲突消解器、行级审查工作台、Playbook / FTS5 Casebook 记忆库与零外部 SDK 原生 MCP 服务。
- **`v0.2.0`（智能探针、自举金丝雀、投机合并列车与里程碑波次）**：上线两层只读代码探针 `ReadOnlyRepoProber`、Smart Intake 智能路由、`BunSelfHostRunner` Boot Canary 自举热重载（失败自动 Revert）、并行投机 `MergeTrain`、指标驱动 `GoalCampaign`、多需求拓扑波次 `Milestone` 无损 Squash 发版、Playbook 噪声卫生审计，以及 15m/24h 分级熔断与自适应 Watchdog 2.0（**27 个原生 MCP 工具**）。
- **`v0.3.0`（Super-Agent 指挥舱、12 款平级 CLI + API 模型池与多项目 GitLab）**：重塑消费级三空间 Web 指挥舱（`受控 / 智能 / 全权` 授权拨盘与 `批准 / 回答 / 解除阻塞` 三动词收件箱）、12 款内置主流编码 CLI 与 HTTP API 平级 `ModelProfile` 模型池（支持 `/models` 实时发现与按次中转注入）、`LiveEventBuffer` SSE 断线重放、多项目胶囊栏与自建私有 GitLab 共享连接。
- **`v0.4.0`（富上下文、并发门禁盲审、对话式先对齐、真机预览 2.0 与 Skills/只读 MCP 桥）**：落地多模态截图/`@文件`/Issue·PR·MR 富上下文直投、预热工作树池（`< 100 ms` 认领）+ 门禁与异构盲审 `Promise.all` 并发冲刺、按仓模型白名单合规锁与实战胜率榜单、GitHub/GitLab 行级评审全双工跟单、1–3 轮渐进式「先对齐」规格工作台、零配置真机预览舱（Before/After 像素对比 + 红框标注重修），以及 `SKILL.md` 按需挂载与外部只读 Worker MCP 桥。
- **`v0.5.0`（跨仓全栈联动、掌上指挥舱 PWA 与免公网双向 IM）**：新增「全部项目」直投与命名「全栈项目组（`WorkspaceGroup`）」双模式跨仓编排（`@repo:path` 跨仓检索、契约先行并发编码 + 漂移自动对账、双工作树端口桥接真机联调、单张跨仓总签收卡、Companion PR/MR 互链与按逆序一键整组原子回滚）；原生内置飞书 `pbbp2` 长连接、Telegram 长轮询与 Slack Socket Mode 免公网双向 IM（强制发送者白名单、引用回复上下文路由、三节点高信噪比截图推卡），以及一次性 SVG 二维码配对、本机零打扰 / 非回环强鉴权、`:4318` 单端口预览反向代理与手机底部大拇指导航 PWA。
- **`v0.5.1`（掌上指挥舱 Android 真机独立 PWA 安装、标准二维码位序与配对重连打磨）**：补齐 WebAPK 标准 `192/512` PNG 图标（独立 `any` / `maskable` 声明）与 `/sw.js` 离线壳层 Service Worker；内置本机持久化根证书（`/api/pocket/ca.crt`）与自动签发局域网/Tailscale IP SAN 的 `:4319` HTTPS 双栈监听及跨端口无感携带令牌跳转；修正 `qr-svg.ts` ISO/IEC 18004 MSB→LSB 格式位顺序与固定暗模块，消除 `?pairCode=` 首屏滞后 `401` 配对弹窗竞态及配对后 SSE 自动重连断流。
