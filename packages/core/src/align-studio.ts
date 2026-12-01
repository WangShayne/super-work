// v1.9.5 Progressive Interactive Spec Alignment Studio — pure, browser/node safe.
import { mergeAllowedPathsWithMentions } from "./rich-context.ts";
import { buildHeuristicSpecClarification } from "./spec-studio.ts";
import type {
  AlignedDecisionItem,
  AlignedSpecContract,
  AlignRoundQuestion,
  CasebookEntry,
  PipelineTemplateId,
  PlaybookEntry,
  RepoConfig,
  RepoProbeContextPack,
  SpecAlignResult,
  SymbolImpactReport,
} from "./types.ts";
import { nowIso } from "./utils.ts";

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fa5]/.test(text);
}

function detectUiContext(text: string, matchedFiles: string[]): boolean {
  if (/(?:ui|ux|组件|页面|弹窗|抽屉|按钮|样式|布局|前端|预览|画布|modal|drawer|view|component|css|tailwind)/i.test(text)) {
    return true;
  }
  return matchedFiles.some((f) => /\.(?:tsx|jsx|vue|svelte|css|scss|html)$/i.test(f));
}

function detectApiStorageContext(text: string, matchedFiles: string[]): boolean {
  if (/(?:api|http|rest|sse|sqlite|sql|db|schema|webhook|route|接口|路由|数据库|存储|持久化|鉴权)/i.test(text)) {
    return true;
  }
  return matchedFiles.some((f) => /(?:routes?|server|storage|sqlite|db|schema|webhook)/i.test(f));
}

export function synthesizeAlignedSpecContract(input: {
  title: string;
  requirement: string;
  baseAllowedPaths: string[];
  baseAcceptanceCriteria: string[];
  baseRoute: "single_ticket" | "epic_dag";
  baseTemplate: PipelineTemplateId;
  baseTddMode?: boolean;
  matchedFiles: string[];
  mentionedPaths?: string[];
  decisions: AlignedDecisionItem[];
  alignedAt?: string;
}): AlignedSpecContract {
  const zh = hasCjk(`${input.title} ${input.requirement}`);
  let lockedPaths = [...input.baseAllowedPaths];
  let route = input.baseRoute;
  let template = input.baseTemplate;
  let tddMode = Boolean(input.baseTddMode);
  const criteria = [...input.baseAcceptanceCriteria];

  for (const d of input.decisions) {
    const ans = d.answer.trim();
    if (!ans) continue;
    if (ans.includes("(**)") || /全仓库|entire\s+repo|all\s+paths/i.test(ans)) {
      lockedPaths = ["**"];
    } else if (/严格锁定单一目录|single\s+directory/i.test(ans) && input.baseAllowedPaths[0]) {
      lockedPaths = [input.baseAllowedPaths[0]];
    }
    if (/Epic|多子任务|multi-?subtask/i.test(ans)) {
      route = "epic_dag";
    } else if (/单工单|single\s+ticket/i.test(ans)) {
      route = "single_ticket";
    }
    if (/Strict|严格审查|强制.*终审/i.test(ans)) {
      template = "strict";
    } else if (/轻量快通|快速交付|fast/i.test(ans)) {
      template = "fast";
    } else if (/lean|精益/i.test(ans)) {
      template = "lean";
    }
    if (/TDD|测试锁|test-first/i.test(ans)) {
      tddMode = true;
    }
    const bullet = `[${d.questionId}] ${ans}`;
    if (!criteria.some((c) => c.includes(ans))) {
      criteria.push(bullet);
    }
  }

  const mergedPaths = mergeAllowedPathsWithMentions(
    lockedPaths.length > 0 ? lockedPaths : ["**"],
    input.mentionedPaths,
    input.requirement,
  );

  const summary =
    input.decisions.length > 0
      ? zh
        ? `已完成 ${input.decisions.length} 项方案决策对齐（路由: ${route === "epic_dag" ? "Epic 多任务" : "单工单"} · 模板: ${template}${tddMode ? " + TDD" : ""} · 范围: ${mergedPaths.join(", ")}）`
        : `Aligned ${input.decisions.length} decision(s) (route: ${route} · template: ${template}${tddMode ? " + TDD" : ""} · scope: ${mergedPaths.join(", ")})`
      : zh
        ? `基于代码探针预生成的初始契约草案（范围: ${mergedPaths.join(", ")}）`
        : `Initial probe-derived specification contract (scope: ${mergedPaths.join(", ")})`;

  return {
    summary,
    decisions: input.decisions,
    lockedAllowedPaths: mergedPaths,
    acceptanceCriteria: criteria.slice(0, 12),
    recommendedRoute: route,
    recommendedTemplate: template,
    ...(tddMode ? { recommendedTddMode: true } : {}),
    matchedFiles: input.matchedFiles.slice(0, 10),
    alignedAt: input.alignedAt ?? nowIso(),
  };
}

export function buildProgressiveSpecAlignment(input: {
  repo: RepoConfig;
  title: string;
  requirement: string;
  round?: number;
  priorDecisions?: AlignedDecisionItem[];
  requestDeeperRound?: boolean;
  mentionedPaths?: string[];
  repoStructure?: string;
  probeContext?: RepoProbeContextPack;
  symbolImpact?: SymbolImpactReport;
  casebookEntries?: CasebookEntry[];
  playbookEntries?: PlaybookEntry[];
}): SpecAlignResult {
  const cleanTitle =
    input.title.trim() ||
    input.requirement
      .trim()
      .split("\n")[0]
      ?.replace(/^[-*#\s]+/, "")
      .slice(0, 72) ||
    "Task Alignment";
  const zh = hasCjk(`${cleanTitle} ${input.requirement}`);
  const priorDecisions = (input.priorDecisions ?? []).filter((d) => d.answer.trim().length > 0);
  const answeredIds = new Set(priorDecisions.map((d) => d.questionId));
  const round = Math.max(
    1,
    Math.min(
      3,
      input.round ??
        (input.requestDeeperRound
          ? Math.max(1, ...priorDecisions.map((d) => d.round || 1)) + 1
          : 1),
    ),
  );

  const base = buildHeuristicSpecClarification({
    repo: input.repo,
    title: cleanTitle,
    description: input.requirement,
    defaultTemplate: input.repo.defaultTemplate,
    repoStructure: input.repoStructure,
    casebookEntries: input.casebookEntries,
    playbookEntries: input.playbookEntries,
    symbolImpact: input.symbolImpact,
    probeContext: input.probeContext,
  });

  const mergedInitialPaths = mergeAllowedPathsWithMentions(
    base.suggestedAllowedPaths,
    input.mentionedPaths,
    input.requirement,
  );
  const isUi = detectUiContext(`${cleanTitle}\n${input.requirement}`, base.matchedFiles);
  const isApi = detectApiStorageContext(`${cleanTitle}\n${input.requirement}`, base.matchedFiles);
  const baseRoute: "single_ticket" | "epic_dag" =
    base.recommendedDispatchMode === "epic" ? "epic_dag" : "single_ticket";

  const candidateQuestions: AlignRoundQuestion[] = [];

  if (round === 1) {
    const scopeDesc = mergedInitialPaths.join(", ");
    candidateQuestions.push({
      id: "scope_boundary",
      round: 1,
      question: zh
        ? "确认本次改动边界（Mandate 授权路径）与编排方式："
        : "Confirm modification scope (Mandate allowedPaths) & dispatch route:",
      options: zh
        ? [
            `聚焦探测范围 (${scopeDesc})，按 ${baseRoute === "epic_dag" ? "Epic 并发子任务" : "单工单"} 推进`,
            "放宽至全仓库 (**)，允许跨模块联动重构",
            `严格锁定主目录 (${mergedInitialPaths[0] ?? "src/**"})，禁止触碰其余文件`,
          ]
        : [
            `Focus on probed scope (${scopeDesc}) via ${baseRoute === "epic_dag" ? "Epic DAG" : "single ticket"}`,
            "Allow full repository (**) for cross-module refactoring",
            `Strictly lock primary path (${mergedInitialPaths[0] ?? "src/**"}) only`,
          ],
      recommendedIndex: 0,
    });

    if (isUi) {
      candidateQuestions.push({
        id: "architecture_strategy",
        round: 1,
        question: zh
          ? "前端交互与组件组织方式倾向哪种实现路线？"
          : "Preferred frontend component & interaction architecture:",
        options: zh
          ? [
              "复用现有设计令牌与状态流，将新增复杂块拆分为独立高内聚子组件",
              "直接在现有组件内最小化增量修改，不新增额外文件",
              "构建独立视图/弹窗容器并通过清晰 Props 契约挂载",
            ]
          : [
              "Reuse existing design tokens & state, extracting complex UI into a focused sub-component",
              "Minimal in-place edits inside existing component files without new modules",
              "Create a standalone container/modal wired via explicit props contract",
            ],
        recommendedIndex: 0,
      });
    } else if (isApi) {
      candidateQuestions.push({
        id: "architecture_strategy",
        round: 1,
        question: zh
          ? "接口契约与数据持久化兼容策略："
          : "API contract & persistence compatibility strategy:",
        options: zh
          ? [
              "100% 向后兼容：新增可选字段与增量列迁移，绝不破坏既有调用方",
              "新增独立版本化端点/模块，与历史逻辑彻底隔离",
              "纯内存/无状态计算实现，不新增数据库持久化字段",
            ]
          : [
              "100% backward-compatible optional fields & additive schema migration",
              "Introduce dedicated isolated endpoint/module without touching legacy routes",
              "Stateless / in-memory computation with zero schema changes",
            ],
        recommendedIndex: 0,
      });
    } else {
      candidateQuestions.push({
        id: "architecture_strategy",
        round: 1,
        question: zh ? "核心模块实现与接口演化边界：" : "Core implementation & public API boundary:",
        options: zh
          ? [
              "保持对外导出符号与类型 100% 兼容，内部干净解耦实现",
              "同步更新上下游调用方签名以消除历史技术债",
              "最小改动精准修复根因，不做顺带结构调整",
            ]
          : [
              "Preserve 100% public export parity while cleanly modularizing internals",
              "Update callers across modules together for a cleaner API signature",
              "Minimal surgical fix at root cause with zero structural churn",
            ],
        recommendedIndex: 0,
      });
    }

    candidateQuestions.push({
      id: "verification_depth",
      round: 1,
      question: zh ? "测试覆盖与验收门禁强度：" : "Verification & automated test rigor:",
      options: zh
        ? [
            "补齐关键路径与边界单元测试，通过类型检查与并发盲审（推荐）",
            "开启红绿 TDD 测试锁（先写失败测试并内核只读锁定，再做实现）",
            "轻量快通（Fast）：仅跑通现有门禁校验，不额外新增测试文件",
          ]
        : [
            "Add targeted unit/integration tests and pass typecheck + concurrent blind review",
            "Enable Red-Green TDD test lock (write & lock failing spec tests before coding)",
            "Fast track: pass existing verification gates without adding new test suites",
          ],
      recommendedIndex: 0,
    });
  } else if (round === 2) {
    if (isUi) {
      candidateQuestions.push({
        id: "ui_feedback_states",
        round: 2,
        question: zh
          ? "界面加载态、异常反馈与响应式细节："
          : "Loading, error states & responsive viewport behavior:",
        options: zh
          ? [
              "补齐加载态禁用防重、内联错误提示与空状态，同时适配桌面与窄屏视口",
              "仅保留简洁加载与错误提示，优先面向桌面宽屏工作台",
            ]
          : [
              "Include loading guards, inline error banners & empty states across desktop & mobile widths",
              "Keep minimal loading/error indicators focused on desktop layout",
            ],
        recommendedIndex: 0,
      });
      candidateQuestions.push({
        id: "i18n_a11y",
        round: 2,
        question: zh ? "多语言（zh/en）与交互无障碍约束：" : "Localization (zh/en) & keyboard accessibility:",
        options: zh
          ? [
              "严格保持 zh/en 词条 100% 对齐，杜绝原生 confirm/alert 并支持键盘快捷键操作",
              "仅使用静态常量文案，无需额外键盘快捷键绑定",
            ]
          : [
              "Maintain 100% zh/en locale key parity, zero native confirm/alert, with keyboard support",
              "Use inline copy without extra keyboard shortcut bindings",
            ],
        recommendedIndex: 0,
      });
    } else if (isApi) {
      candidateQuestions.push({
        id: "error_edge_handling",
        round: 2,
        question: zh ? "异常输入、超时与敏感数据防护：" : "Input validation, timeouts & secret redaction:",
        options: zh
          ? [
              "严格校验入参并返回明确 4xx，外部调用设超时上限，密钥/Token 全程脱敏",
              "采用轻量默认兜底，依赖上层全局异常捕获处理",
            ]
          : [
              "Validate inputs with explicit 4xx responses, enforce timeouts & redact secrets/tokens",
              "Rely on lightweight defaults and top-level error middleware",
            ],
        recommendedIndex: 0,
      });
      candidateQuestions.push({
        id: "concurrency_safety",
        round: 2,
        question: zh ? "并发访问与重试幂等要求：" : "Concurrency & retry idempotency:",
        options: zh
          ? [
              "保证重复请求幂等安全，状态变更使用原子写或队列串行化",
              "按单会话低并发场景设计，无需额外幂等键或锁",
            ]
          : [
              "Ensure retry idempotency and atomic/serialized state updates",
              "Optimize for single-session usage without extra locking overhead",
            ],
        recommendedIndex: 0,
      });
    } else {
      candidateQuestions.push({
        id: "edge_regression",
        round: 2,
        question: zh ? "极端边界与异常回退策略：" : "Edge cases & fallback behavior:",
        options: zh
          ? [
              "显式覆盖空输入、超限截断与中断清理，失败时安全降级不抛未捕获异常",
              "聚焦主流程确定性输入，遇异常直接快速失败报错",
            ]
          : [
              "Handle empty inputs, size caps & abort cleanup with graceful fallback",
              "Fail fast on unexpected inputs without fallback branches",
            ],
        recommendedIndex: 0,
      });
    }
  } else {
    candidateQuestions.push({
      id: "delivery_rollout",
      round: 3,
      question: zh ? "交付合入前的最终人工把关方式：" : "Final human sign-off policy before delivery:",
      options: zh
        ? [
            "沿用当前仓库自治预设（智能风险门禁自动放行低风险改动，高风险提醒签字）",
            "本单强制升级为 Strict 严格终审（无论风险高低均停在待签收卡由我确认）",
          ]
        : [
            "Follow current repository Autonomy Preset (risk-gated auto-delivery)",
            "Force Strict manual sign-off in Needs You before merging",
          ],
      recommendedIndex: 0,
    });
  }

  const questions = candidateQuestions.filter((q) => !answeredIds.has(q.id)).slice(0, 3);
  const draftContract = synthesizeAlignedSpecContract({
    title: cleanTitle,
    requirement: input.requirement,
    baseAllowedPaths: mergedInitialPaths,
    baseAcceptanceCriteria: base.acceptanceCriteria,
    baseRoute,
    baseTemplate: base.recommendedTemplate,
    baseTddMode: base.recommendedTddMode,
    matchedFiles: base.matchedFiles,
    mentionedPaths: input.mentionedPaths,
    decisions: priorDecisions,
  });

  return {
    round,
    canDeepen: round < 3,
    readyToLaunch: true,
    questions,
    draftContract,
    rationale: base.rationale,
    ...(base.probeSteps ? { probeSteps: base.probeSteps } : {}),
  };
}
