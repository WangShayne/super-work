<p align="center">
  <img src="./assets/logo.png" alt="super-work logo" width="120" height="120" />
</p>

<h1 align="center">super-work</h1>

<p align="center">
  <strong>异步自主研发工作流编排内核与本地超级智能体决策指挥舱</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v0.5.0-6366F1?style=flat-square" alt="Version v0.5.0" />
  <img src="https://img.shields.io/badge/runtime-Bun_%3E%3D_1.3-18181B?style=flat-square&logo=bun" alt="Bun >= 1.3" />
  <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript Strict" />
  <img src="https://img.shields.io/badge/MCP-27_Tools-10B981?style=flat-square" alt="MCP 27 Tools" />
  <img src="https://img.shields.io/badge/Harness-CLI_%2B_API-8B5CF6?style=flat-square" alt="Dual-Harness CLI + API" />
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="#60-秒快速开始">快速开始</a> · <a href="./USAGE.zh-CN.md">使用指南</a> · <a href="./ARCHITECTURE.zh-CN.md">架构设计</a>
</p>

---

## 为什么需要 `super-work`？

> **AI 辅助软件工程的核心瓶颈早已不是单轮模型智商，而是人类的注意力带宽。**

受 DeepSeek Harness 团队《*Super-agent 设计探索：迈向更自主的 Agent 系统*》启发，**`super-work`** 将开发者从同时紧盯 3–5 个终端窗口的“微操监工”解放为**设定边界与签收结果的决策者**。轻量控制面常驻后台负责分诊路由、划分隔离 `git worktree` 与 OS 沙箱护栏、运行确定性验收门禁并调度异构模型交叉盲审——**只有在真正需要人类判断的时刻才打扰你**。

| 维度 | 传统多终端手动盯盘 | `super-work` 受治理的超级智能体自治 |
| :--- | :--- | :--- |
| **工作区安全** | Agent 直接改动当前目录，多任务互相覆盖污染 | 预热 `git worktree` 热备池（`< 100ms` 认领）+ 不可变 `Mandate` + macOS Seatbelt / Linux `bwrap` 原生沙箱 |
| **模型与成本策略** | 绑定单一 CLI 订阅或单一 API 工具 | **双轨平级模型池 + 按仓合规锁**：12 款主流 CLI + 直连 API 自由混搭，支持按仓模型覆盖、白名单硬围栏与实战胜率榜单自适应选模 |
| **质量把关** | 依赖模型口头声称“测试已通过” | **门禁 + 异构盲审并发冲刺** + **一键真机预览舱（Before/After 像素对比 + 红框标注重修）** |
| **注意力消耗** | 频繁切屏喂上下文、翻看原始 JSON/SSE 报文 | **对话式「先对齐」规格锁定** + **富上下文直投** + **Skills 按需挂载 / 只读 MCP 桥** + **「需要你处理」** 收件箱 |
| **交付与回滚** | 手工切分支合并或高风险直接 `git push` | 风险评分 **Outbox**、**并行投机合并列车**、**GitHub PR / 私有 GitLab MR 全双工跟单**、无损 **Squash 发版** 与 **一键 Revert** |

---

## 核心架构 —— 双基座（Dual-Harness）模型

`super-work` 将**确定性的外层治理基座**与**可插拔的内层编码基座**解耦：既守住确定性的安全与门禁上限，又完整保留原厂 CLI 的协同训练编码能力与包月性价比。

```mermaid
flowchart TB
  subgraph Surfaces["多端交互入口"]
    UI["Web 决策指挥舱 (React + Tailwind v4)"]
    CLI["super-work CLI (super-work do)"]
    MCP["零外部 SDK 原生 MCP 服务 (27 工具 · HTTP + stdio)"]
    WH["双向 IM (飞书 WS / Telegram / Slack) · 掌上指挥舱 PWA"]
  end

  subgraph Outer["外层治理基座 (@super-work/core)"]
    Router["Smart Intake 智能分诊 + 只读代码探针"]
    Sandbox["隔离 Git Worktree + 不可变 Mandate + OS 硬沙箱"]
    Gates["确定性质量门禁 (增量测试 · 运行时冒烟 · CDP 视觉回归)"]
    Review["异构模型交叉盲审 + 确定性风险评分 (0-100)"]
    Delivery["事务发件箱 · 投机合并列车 · 里程碑发版 · Boot Canary 自举重载"]
  end

  subgraph Inner["可插拔内层编码基座 (@super-work/drivers)"]
    TrackCLI["原厂 CLI 基座: Claude Code · Codex · OpenCode · Gemini CLI"]
    TrackAPI["内置 API 基座: DeepSeek · OpenAI 兼容 · Anthropic 兼容 · 本地 Ollama"]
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

## 60 秒快速开始

### 环境要求
- **[Bun](https://bun.sh)** `>= 1.3` 与 **`git`**（被接管的本地仓库需至少包含一次初始 `git commit` / 有效 `HEAD`）
- *可选编码引擎*：任一已登录本机 CLI（`claude`、`codex`、`opencode`、`gemini`），或任一 DeepSeek / OpenAI / Anthropic 兼容 API Key，或本地 `Ollama`（如需自动提 GitHub PR / Release 可选装 `gh`）

### 1. 安装、构建与启动

```bash
git clone https://github.com/WangShayne/super-work.git
cd super-work

bun install
bun run build
bun run dev
# 守护进程 API + SSE: http://127.0.0.1:4318
# Web 决策指挥舱:     http://localhost:5173
```

### 2. 零配置引导
1. 打开 `http://localhost:5173` —— 首次运行向导会自动扫描本机已登录 CLI，**一键完成控制 / 编码 / 审查模型配置**（`POST /api/setup/quick-start`）。
2. 添加任意本地 Git 仓库 —— 系统只读探测项目技术栈（Bun / Node / Rust / Python / Go）、基准分支与测试门禁命令并自动填好（`POST /api/repos/detect`）。

### 3. 下达第一条任务

可直接在首页 **Hero Composer** 输入自然语言需求，或通过命令行一键派发：

```bash
# 指定授权范围派发任务
super-work do "新增 /healthz 健康检查接口并附带延迟统计 scope:packages/server/**"

# 仅预览智能拆单与路由计划，不实际创建工单
super-work do "将鉴权中间件重构为可组合守卫" --preview

# 阻塞等待流式输出直至门禁验收与交付完成
super-work do "修复设置页深色模式对比度细节" --wait

# 将需求归入指定版本发布里程碑
super-work do "为运行摘要新增 CSV 导出支持" --milestone v0.5.1
```

---

## 六大核心能力

### 1. 消费级简洁首页，先对齐、真机预览与富上下文多项目指挥舱
- **首页工作台（Home）**：
  - **对话式「先对齐再动手」（Interactive Align Studio）**：针对模糊或高价值需求，点击显式 **「先对齐」** 即可结合只读代码探针开展 1–3 轮自适应焦点问答（每轮 `<= 3` 题，随时一键 **「对齐完毕，立即开跑」**），合成结构化契约 `AlignedSpecContract` 并自动锁定 `Mandate.allowedPaths`。
  - **富上下文 Hero Composer 与按需 Skills 胶囊**：支持粘贴/拖拽/上传 UI 截图（视觉模型原生直读，纯文本模型自动触发视觉摘要降级）、`@` 符号仓库文件/目录模糊补全、GitHub / 私有 GitLab Issue·PR·MR 链接自动解析、按需 **Skills 技能胶囊**，配合仓库感知快捷示例与 `受控 / 智能 / 全权` 自治拨盘。
  - **多项目胶囊栏与需要你处理（Needs You）**：顶部 `全部项目` 总览与单项目一键切换；所有人工介入统一收敛为 **批准（Approve）**、**回答（Answer）**、**解除阻塞（Unblock）** 三类动作（签收卡内嵌一键真机预览与富上下文回帖）。
  - **进行中的工作与 SSE 断线重放**：运行中任务卡片直接展示实时跳秒计时器、结构化工具/思考/门禁动作标题与行内可展开 **「实况 (n)」** 面板；服务端内置环形事件回放缓冲（`GET /api/events`）与单调 `eventRevision` 对账，刷新或断线重连零丢状态。
- **详情抽屉（DeepDive Drawer）与真机预览舱 2.0**：顶部内嵌待拍板卡片与已对齐规格契约卡，配备**零配置一键真机交互预览舱**（自动识别 Vite/Vue/React/Next/Nuxt/Astro/静态页面、桌面/平板/手机视口切换、15 分钟闲置自动休眠、按需 **Before/After 像素级视觉对比** 与 **红框圈选标注重修**）、文件级 Diff Studio + 行级审查篮、快照时间旅行与富上下文 **Live Steer** 实时纠偏栏。
- **历史与可折叠引擎室（Engine Room）**：发布与工单时间线、交互式泳道/SVG **DAG Studio**、精要设置、`⌘K` **幕僚长只读探针问答**，以及收纳契约门禁、经验/判例库、巡航/战役、工作树/合并列车、飞行记录仪与 System Doctor 的开发者引擎室。

### 2. 双轨平级大模型池、按仓合规锁与实战胜率榜单
- **12 款主流 CLI 与 API 完全平级**：内置 12 款编码 CLI（`claude`、`codex`、`opencode`、`gemini`、`dsh`、`grok`、`pi`、`qwen`、`aider`、`goose`、`kimi`、`cursor` + 自定义 `custom` CLI）与 API 模型（`DeepSeek`、`OpenAI 兼容`、`Anthropic 兼容`、`本地 Ollama`）作为同级 `ModelProfile` 统一纳管。
- **按仓模型覆盖与合规白名单硬锁**：支持为每个代码仓单独覆盖控制 / 编码 / 审查模型，并可开启 **「严格锁定可用模型白名单」**（私有商业项目禁走公有免费模型，全链路硬拦截控制分诊、编码、盲审、视觉摘要与故障回退）。
- **引擎实战表现榜单与自适应路由**：基于本地 SQLite 真实 `StageRun` 数据统计一次过门禁率、平均耗时、均摊花费与熔断次数（支持 `全部项目 / 当前仓库` 切换；`< 3` 次运行启用冷启动保护分，累计 `>= 3` 次自动驱动 `auto` 择优加权）。

### 3. 预热工作树池、并发门禁盲审与纵深隔离护栏
- **预热 `git worktree` 热备池 + 门禁盲审并发冲刺**：后台为活跃仓库懒加载维护 1 个已镜像依赖并跑完 `setupCommands` 的热备工作树（`git worktree move` `< 100ms` 秒级认领）；`implement` 收尾时**并行启动确定性验收门禁与异构模型 Diff 盲审**——双绿直通 `rebase` 省去独立串行阶段，门禁报错 `350ms` 极速中止在途盲审省 Token，双侧问题合并一次性返修。
- **不可变 `Mandate` 与 OS 原生硬沙箱**：通过 macOS Seatbelt / Linux `bwrap` 锁定写边界并屏蔽 `.env*`、`*.pem`、`*.key` 与只读 `super-work.json`；支持 `--tdd` 红绿测试文件内核级只读锁与收件箱 **「一键扩权并继续」**。
- **三层自动化验收**：基于 Diff 波及面的 **增量门禁（`impact_scoped`）**、自动分配空闲端口的 **运行时服务冒烟门禁（`smokeCheck`）**，以及零第三方依赖的 **CDP 无头浏览器控制台与 PNG 像素级视觉回归门禁（`browserCheck`）**。

### 4. 跨仓全栈联动、GitHub / 私有 GitLab 全双工跟单与自愈
- **跨仓全栈协同组（`WorkspaceGroup`）与契约先行并行**：支持将前后端/共享库绑定为全栈工作区组，原生支持 `@repo:path` 跨仓文件补全、**契约先行并行（Contract-First Parallel）** 与 `shared_lib` 编译期串行调度、上游契约漂移对账（`contract_drift_reconcile`）、双 Worktree 动态端口全栈联调预览（`$SUPER_WORK_UPSTREAM_PORT`）、聚合原子签收与 `barrierGroupId` 逆序一键回滚。
- **Smart Intake 智能路由**：结合只读代码探针（`ReadOnlyRepoProber`）自动将一句话需求路由为单工单（`lean` 精益快通或 `standard`）、跨模块/跨仓并发 `Epic DAG`，或量化指标驱动的 **目标战役（`goal_campaign`）**。
- **GitHub PR & 自建私有 GitLab MR 全双工跟单**：完整采集 GitHub 行级 Diff Review 评论（`pulls/:number/comments`）与私有 GitLab MR 顶层评论、行级 `discussions` 及失败 Pipeline Job 日志尾部；`super-work` 自建 PR/MR 自动唤醒原分支闭环返修（上限 3 轮），人工外部 PR/MR 仅在显式 `@super-work` 召唤时安全接管并按需拉取远端源分支。
- **定时巡航与 Watchdog 2.0 分级熔断**：按 Cron 静默巡检（无异常零垃圾工单），实时监测流静默与代码横跳，对瞬时故障（15 分钟）与额度/鉴权故障（24 小时）分级熔断换引擎接力，并在变基冲突时启动 **3-Way 语义冲突消解器**。

### 5. 风险评分交付、一键里程碑发版与自举金丝雀热演进
- **0–100 风险评分门禁 + 并行投机合并列车**：综合 Diff 规模、敏感路径、符号影响扇出与视觉差异计算风险分，驱动 **事务发件箱（Outbox）** 与最多 3 槽位累加验证的 **Speculative Merge Train**（单单快通 Smart-Bypass、失败槽位二分剔除，完整保留每单 `git revert -m 1` 一键回滚能力）。
- **里程碑波次编排与直接发版**：支持多需求拓扑波次推进（`direct_main` 或零中途打扰的 `milestone_branch`），也支持主干就绪后直接创建发布里程碑——在首页待发布卡片内直接勾选 **同步版本号 / 树一致性无损 Squash / 创建注释 Tag / 推送远端 `origin` / 创建 GitHub Release** 一键完成发版。
- **Boot Canary 自举热重载（`BunSelfHostRunner`）**：当改动合入 `super-work` 自身主干时，自动构建并在随机端口冷启金丝雀实例探活 `/api/health`；探活通过后排空在途任务、刷盘 SQLite WAL 并平滑热重启，若构建或探活失败则自动 `git revert` 坏提交保障在线服务不断流。

### 6. 越用越聪明的仓库记忆、Skills 技能包与双层 MCP 生态
- **自净化经验与判例沉淀**：**Playbook 经验库**内置噪声卫生审计（自动拦截一次性审批备注污染并支持一键清理），**Casebook 历史判例库**支持 SQLite FTS5 混合召回并在工单回滚时自动翻转为反面避坑警示，配合隔离 **Golden Eval 黄金评测台** 与 **`VACUUM INTO` 零锁在线热备份/原子恢复**。
- **Skills 技能包按需挂载与只读 Worker MCP 工具桥**：自动注入仓库 `AGENTS.md` / `CLAUDE.md` 规范，并从仓库 `.agents/skills`、`.claude/skills` 与全局 `~/.agents/skills` 按任务自动精选 `<= 2` 个 `SKILL.md`（避免全量塞爆上下文）；支持一键扫描导入本机 Claude / Cursor / Codex MCP 配置（自动剔除 `super-work` 防递归死循环、密钥脱敏存储、默认开启 `readOnlyFilter` 硬拦截写副作用工具），双轨桥接至 `ApiWorkerDriver` 与 `ClaudeCodeDriver`。
- **掌上指挥舱 PWA 与零公网双向 IM 控制面**：原生支持飞书长连接（零外部 SDK 二进制 `pbbp2.Frame` WebSocket）、Telegram `getUpdates` 长轮询与 Slack Socket Mode，内网直连无需公网域名；支持引用回复精准拍板/纠偏、自然语言与截图派单、高信噪比三节点推送；配合扫码/6 位 PIN 配对（Tailscale / 局域网自动发现、SHA-256 设备令牌）与 `:4318` 单端口手机真机预览反向代理 + 触控红框标注。
- **原生生态互联**：零外部 SDK 的外层 **MCP JSON-RPC 2.0 服务**（`GET/POST /api/mcp` 与 `super-work mcp` stdio 桥接）暴露 **27 个工具与 3 个资源**，并支持 GitHub HMAC 入站 Webhook、飞书/Slack/Discord 通知及防爬虫误触的移动端签名拍板卡片。

---

## 三档自治预设（Autonomy Presets）

可在首页输入框工具栏随时按仓库切换委托权限：

| 预设档位 | 运行与门禁策略 | 何时打扰你 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **受控（Guarded）** | `auto` + `always_signoff` | 每次合入主干 / 建 PR 前均停下等你签字（含异常阻塞） | 核心生产仓库、首次接入新代码库 |
| **智能（Smart，默认）** | `auto` + `risk_gated` | 低风险改动通过全量门禁与盲审后自动合入；高风险或触及敏感路径时请你拍板 | 日常主力研发 —— 兼顾吞吐效率与安全护栏 |
| **全权（Autonomous）** | `auto` + `always_auto` | 端到端全自动交付；**仅**在真实受阻（冲突、越界、超预算）时通知你 | 测试完备的成熟仓库、夜间无人值守推进 |

---

## CLI 与 MCP 速查

### 常用 CLI 指令

```bash
super-work do "<需求描述>" [--preview] [--wait] [--milestone vX.Y.Z]
super-work status                              # 查看守护进程、可用引擎与队列快照
super-work inbox list                          # 查看待拍板的收件箱事项
super-work inbox batch --low-risk --approve    # 一键批量批准低风险待决项
super-work steer <ticketId> "<纠偏指令>"       # 回合中无损实时纠偏并续跑
super-work milestone list                      # 查看活跃与历史发布里程碑
super-work milestone release <id> --bump --squash --tag --push
super-work ask "当前有哪些阻塞风险？"          # 幕僚长只读代码与态势探针问答
super-work doctor [--fix] [--prune-playbooks]  # 系统体检、孤儿目录回收与噪声规则清理
super-work service install|start|stop|status   # 管理 macOS launchd / Linux systemd 常驻服务
```

### 接入 MCP 客户端（Claude Code / Cursor / Antigravity）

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

也可直接连接 Streamable HTTP 端点：`http://127.0.0.1:4318/api/mcp`。

---

## Monorepo 分包结构与开发命令

```text
super-work/
├── assets/             # 品牌视觉资产 (高清透明 logo.png、纯矢量 logo.svg)
├── packages/
│   ├── core/           # @super-work/core    — 零 UI 编排内核、Mandate、记忆、看门狗、Outbox、MCP 协议
│   ├── drivers/        # @super-work/drivers — bun:sqlite + FTS5、GitWorktreeProvider、OS 沙箱、CLI 与 API 驱动
│   ├── server/         # @super-work/server  — Hono HTTP/SSE 守护进程、实时回放缓冲、Webhook 与静态前端托管
│   ├── cli/            # @super-work/cli     — 一等公民命令行客户端与 stdio MCP 桥接器
│   └── web/            # @super-work/web     — React 19 + Vite + Tailwind v4 决策指挥舱（零 core 运行时打包）
└── scripts/dev.ts      # 前后端并行开发与自举热重载（exit 75）守护启动器
```

```bash
bun test              # 运行全量单元、SQLite/FTS5、Watchdog、真实 Git Worktree E2E 与 API 测试
bun run typecheck     # 全工作区 5 个包严格 TypeScript 类型检查
bun run build         # 构建生产前端静态产物至 packages/web/dist（单分包均 < 500 kB）
bun run setup         # 终端交互式 CLI 环境扫描与模型引导配置
```

---

## 环境变量（全部可选）

无需配置任何环境变量即可启动——所有模型配置与密钥均可在 Web「大模型与角色」Studio 中可视化管理并掩码持久化于本地 SQLite，未配置外部模型时自动使用离线零消耗的 `HeuristicControlLLM`。模板见 [.env.example](./.env.example)。

| 环境变量 | 说明 |
| :--- | :--- |
| `DEEPSEEK_API_KEY` | 自动注入 DeepSeek 控制面配置（默认 `https://api.deepseek.com/v1` · `deepseek-chat`）。 |
| `OPENAI_API_KEY` | 自动注入 OpenAI 控制面配置（默认 `https://api.openai.com/v1` · `gpt-4o-mini`）。 |
| `SUPER_WORK_LLM_API_KEY` / `_BASE_URL` / `_MODEL` | 自定义 OpenAI 兼容控制面接口密钥、地址与模型覆盖。 |
| `SUPER_WORK_ENABLE_CLI_LLM=1` | 无 API Key 时允许控制面降级复用无工具受限模式的本机 `claude -p --tools ""`。 |
| `SUPER_WORK_DATA_DIR` | `super-work.db`、Spill 产物与 `worktrees/` 存储目录（默认 `./.super-work`）。 |
| `PORT` / `HOST` | 守护进程监听端口与地址（默认 `127.0.0.1:4318`；绑定非回环地址强制要求 `SUPER_WORK_TOKEN`）。 |
| `SUPER_WORK_TOKEN` | 保护所有 `/api/*` REST、MCP 与 SSE 端点的 Bearer / Query 鉴权令牌。 |
| `GITHUB_WEBHOOK_SECRET` / `SUPER_WORK_ACTION_SECRET` | `POST /api/webhooks/github` 入站验签与移动端一键审批卡片（`/api/webhooks/action`）签名密钥。 |

---

## REST 与 SSE 接口速览

| 领域模块 | 核心端点 |
| :--- | :--- |
| **智能分诊、对齐与富上下文** | `POST /api/intake`、`POST /api/intake/preview`、`POST /api/specs/align`、`GET /api/repos/:id/files`、`POST /api/context/resolve-link`、`POST /api/specs/clarify`、`POST /api/chief/ask`、`POST /api/triggers` |
| **工单与并发编排** | `GET/POST /api/tickets`、`GET /api/tickets/:id`、`POST /api/tickets/:id/{steer,message,deliver,revert,cancel}`、`POST /api/epics{/preview}` |
| **审查、快照与真机预览** | `GET/POST /api/tickets/:id/review-comments`、`GET /api/tickets/:id/checkpoints`、`POST /api/tickets/:id/checkpoints/:cpId/restore`、`GET/POST/DELETE /api/previews`、`POST /api/tickets/:id/{visual-diff,visual-rework}` |
| **收件箱、发件箱与合并列车** | `GET /api/inbox`、`POST /api/inbox/:id/resolve`、`POST /api/inbox/batch-resolve`、`GET /api/outbox`、`GET /api/merge-train`、`POST /api/merge-train/{flush,:id/eject}` |
| **里程碑、战役与巡航** | `GET/POST /api/milestones`、`POST /api/milestones/:id/{release,cancel}`、`GET/POST /api/campaigns`、`GET/POST /api/routines`、`POST /api/routines/:id/run` |
| **仓库、全栈组、记忆与评测** | `GET/POST /api/repos`、`PATCH/DELETE /api/repos/:id`、`GET/POST/DELETE /api/workspace-groups*`、`GET /api/cross-repo/files`、`POST /api/barriers/:groupId/{linked-preview,revert}`、`GET/POST/DELETE /api/gitlab-connections`、`GET /api/memory/search`、`GET/POST /api/evals/{cases,run}` |
| **模型池、Skills/MCP 与遥测** | `GET /api/health`、`GET /api/setup/status`、`POST /api/setup/{quick-start,scan,configure,test-model,models}`、`GET /api/skills`、`GET/POST/PATCH/DELETE /api/setup/mcp-servers*`、`GET /api/system/leaderboard`、`GET/POST /api/system/{doctor,doctor/fix,engines,backups,reload}`、`GET /api/metrics`、`GET /api/digest` |
| **掌上指挥舱、双向 IM、MCP 与实时流** | `GET /api/events`（SSE）、`GET/POST /api/mcp`、`GET/POST/PATCH/DELETE /api/im/channels*`、`GET /api/pocket/{status,network}`、`POST /api/pocket/{pair,pair/exchange}`、`DELETE /api/pocket/devices/:id`、`ALL /api/previews/:id/proxy/*`、`POST /api/webhooks/{github,gitlab,chatops}` |

---

## 延伸文档

- **完整操作与实战手册**：[USAGE.zh-CN.md](./USAGE.zh-CN.md) · [USAGE.md](./USAGE.md)
- **架构设计、核心契约与版本演进志**：[ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) · [ARCHITECTURE.md](./ARCHITECTURE.md)
- **工程护栏与贡献规范**：[AGENTS.md](./AGENTS.md)
