import { useEffect, useReducer, useRef, useState } from "react";
import {
  Bug,
  Compass,
  Eye,
  FolderGit2,
  GitBranch,
  Layers,
  Loader2,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../api.ts";
import { useI18n, type TranslationKey } from "../i18n.tsx";
import { AlignStudioCard, SkillPickerPill } from "./composer/AlignStudioCard.tsx";
import { RichContextStrip, useRichContextController } from "./context/RichContextStrip.tsx";
import type {
  AlignedDecisionItem,
  AlignedSpecContract,
  AutonomyPreset,
  PublicModelProfile,
  RepoConfig,
  RepoStarterContext,
  RepoStarterExample,
  RequirementIntakePlan,
  RequirementRouteKind,
  SpecAlignResult,
  WorkspaceGroup,
} from "../types.ts";
import {
  AUTONOMY_PRESETS,
  formatScopeTokens,
  inferAutonomyPreset,
  isSemver,
  parseMilestoneRequirements,
  parsePathList,
  withScopeTokens,
} from "../utils/superAgent.ts";
import {
  INITIAL_STARTER_STATE,
  isScaffoldOnlyText,
  reduceStarterComposer,
  type StarterComposerAction,
  type StarterComposerState,
  type StarterId,
} from "../utils/starterComposer.ts";

interface HeroComposerProps {
  repo: RepoConfig | undefined;
  repos: RepoConfig[];
  workspaceGroups?: WorkspaceGroup[];
  selectedRepoId: string;
  onSelectRepo: (id: string) => void;
  onChangeAutonomyPreset: (repoId: string, preset: AutonomyPreset) => void;
  /** Peer model profiles; only `ready` ones are offered in Options → Model. */
  modelProfiles: PublicModelProfile[];
  onSubmitted: (route: RequirementRouteKind | "milestone") => Promise<void> | void;
  onOpenAddRepo: () => void;
}

const INPUT_CLS =
  "w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus-visible:border-indigo-500";

const PRESET_ACTIVE: Record<AutonomyPreset, string> = {
  guarded: "bg-sky-500/20 text-sky-300 border-sky-500/40",
  smart: "bg-indigo-500/20 text-indigo-200 border-indigo-500/40",
  autonomous: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
};

const STARTERS: { id: StarterId; icon: typeof Bug }[] = [
  { id: "bug", icon: Bug },
  { id: "feature", icon: Sparkles },
  { id: "refactor", icon: Layers },
  { id: "release", icon: GitBranch },
];

function planLabelKey(plan: RequirementIntakePlan) {
  if (plan.route === "epic_dag") return "composer.plan.multi" as const;
  if (plan.route === "goal_campaign") return "composer.plan.loop" as const;
  return "composer.plan.single" as const;
}

export function HeroComposer({
  repo,
  repos,
  workspaceGroups = [],
  selectedRepoId,
  onSelectRepo,
  onChangeAutonomyPreset,
  modelProfiles,
  onSubmitted,
  onOpenAddRepo,
}: HeroComposerProps) {
  const { locale, t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [plan, setPlan] = useState<RequirementIntakePlan | null>(null);
  const [alignment, setAlignment] = useState<SpecAlignResult | null>(null);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [busy, setBusy] = useState<"preview" | "align" | "run" | null>(null);
  const [error, setError] = useState("");
  const [scopePaths, setScopePaths] = useState("");
  /** "auto" or a ModelProfile id. */
  const [modelId, setModelId] = useState("auto");
  const [budget, setBudget] = useState("");
  const [starterContext, setStarterContext] = useState<RepoStarterContext | null>(null);
  const starterCacheRef = useRef<Map<string, RepoStarterContext>>(new Map());

  const allScaffolds = STARTERS.map(({ id }) => t(`composer.starter.${id}.scaffold` as TranslationKey));
  const [composer, dispatch] = useReducer(
    (s: StarterComposerState, a: StarterComposerAction) => reduceStarterComposer(s, a, allScaffolds),
    INITIAL_STARTER_STATE,
  );
  const { text, activeStarter, releaseMode, version, milestoneTitle, optionsOpen } = composer;
  const hasCustomOptions = scopePaths.trim() !== "" || modelId !== "auto" || budget.trim() !== "";
  useEffect(() => {
    dispatch({ type: "custom_options", value: hasCustomOptions });
  }, [hasCustomOptions]);

  const activeWorkspaceGroup = workspaceGroups.find((g) => g.id === selectedRepoId);
  const isCrossRepoScope =
    repos.length > 0 && (selectedRepoId === "__all__" || Boolean(activeWorkspaceGroup));
  const singleRepoId = repo?.id ?? "";
  const dispatchScopeId = isCrossRepoScope ? selectedRepoId : singleRepoId;

  useEffect(() => {
    if (!singleRepoId) {
      setStarterContext(null);
      return;
    }
    const cached = starterCacheRef.current.get(singleRepoId);
    if (cached) {
      setStarterContext(cached);
    }
    let cancelled = false;
    api
      .getRepoStarterContext(singleRepoId)
      .then(({ context }) => {
        starterCacheRef.current.set(singleRepoId, context);
        if (!cancelled) setStarterContext(context);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [singleRepoId]);
  const requirement = text.trim();
  const richCtx = useRichContextController({
    repoId: dispatchScopeId,
    value: text,
    onChange: (val) => {
      dispatch({ type: "text", value: val });
      if (plan) setPlan(null);
    },
    inputRef: textareaRef,
  });
  const versionOk = !releaseMode || isSemver(version);
  // Release mode may run with an empty box; Rich Context (screenshots / resolved links) may also dispatch directly.
  const canRun = Boolean(
    dispatchScopeId &&
      (requirement ||
        richCtx.attachments.length > 0 ||
        richCtx.resolvedLinks.length > 0 ||
        (releaseMode && !isCrossRepoScope && isSemver(version))) &&
      versionOk &&
      busy === null,
  );
  const scope = parsePathList(scopePaths);
  const scopeTokens = formatScopeTokens(scope);
  const activePreset = inferAutonomyPreset(repo);
  const allowedRepoSet =
    !isCrossRepoScope && repo?.enforceModelAllowlist && repo.allowedModelIds?.length
      ? new Set(repo.allowedModelIds)
      : null;

  const buildPayload = (alignedSpec?: AlignedSpecContract) => ({
    repoId: dispatchScopeId,
    ...(activeWorkspaceGroup ? { workspaceGroupId: activeWorkspaceGroup.id } : {}),
    // Scope paths become explicit `scope:<glob>` tokens, which core intake parses deterministically
    // into mandate.allowedPaths (packages/core/src/intake.ts extractScopeTags → inferModuleScopedPaths).
    requirement: withScopeTokens(requirement, scope),
    preferredRoute: "auto" as const,
    preferredModelId: modelId === "auto" ? undefined : modelId,
    maxBudgetUsd: Number(budget) > 0 ? Number(budget) : undefined,
    ...(richCtx.attachments.length > 0 ? { attachments: richCtx.attachments } : {}),
    ...(richCtx.resolvedLinks.length > 0 ? { resolvedLinks: richCtx.resolvedLinks } : {}),
    ...(richCtx.mentionedPaths.length > 0 ? { mentionedPaths: richCtx.mentionedPaths } : {}),
    ...(selectedSkillIds.length > 0 ? { skillIds: selectedSkillIds } : {}),
    ...(alignedSpec ? { alignedSpec } : {}),
  });

  const onChangeText = (value: string, cursor?: number | null) => {
    dispatch({ type: "text", value });
    richCtx.syncCursorMention(value, cursor);
    if (plan) setPlan(null);
  };

  const clearComposer = () => {
    dispatch({ type: "clear" });
    setScopePaths("");
    setSelectedSkillIds([]);
    richCtx.clearRichContext();
    setPlan(null);
    setAlignment(null);
    setError("");
  };

  const toggleStarter = (id: StarterId) => {
    const scaffold = t(`composer.starter.${id}.scaffold` as TranslationKey);
    const activating = activeStarter !== id;
    dispatch({ type: "toggle", id, scaffold });
    if (activating && id === "release" && !version && starterContext?.nextPatchVersion) {
      dispatch({ type: "version", value: starterContext.nextPatchVersion });
    }
    if (plan) setPlan(null);
    if (!activating) return;
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      // 光标落在预填模板末尾，便于直接追加条目。
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }, 0);
  };

  const applyStarterExample = (ex: RepoStarterExample) => {
    const prompt = locale === "zh" ? ex.promptZh : ex.promptEn;
    dispatch({ type: "text", value: prompt });
    if (ex.suggestedVersion) {
      dispatch({ type: "version", value: ex.suggestedVersion });
    }
    if (ex.scopePaths && ex.scopePaths.length > 0) {
      setScopePaths(ex.scopePaths.join(", "));
      dispatch({ type: "options_open", value: true });
    } else {
      setScopePaths("");
    }
    if (plan) setPlan(null);
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }, 0);
  };

  const activeExamples =
    activeStarter && starterContext
      ? starterContext.examples.filter((e) => e.category === activeStarter)
      : [];

  /** 仅清空文本：普通模式取消 starter 高亮，releaseMode 保留版本栏（reducer "text" 语义）。 */
  const clearText = () => {
    dispatch({ type: "text", value: "" });
    setPlan(null);
    setError("");
    textareaRef.current?.focus();
  };

  const handlePreview = async () => {
    if (!requirement || !dispatchScopeId) return;
    setBusy("preview");
    setError("");
    try {
      const res = await api.previewIntake({ ...buildPayload(), previewOnly: true });
      setPlan(res.plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleAlign = async (opts?: {
    priorDecisions?: AlignedDecisionItem[];
    requestDeeperRound?: boolean;
  }) => {
    if (!requirement || !dispatchScopeId) return;
    setBusy("align");
    setError("");
    try {
      const res = await api.alignSpec({
        repoId: dispatchScopeId,
        requirement: withScopeTokens(requirement, scope),
        priorDecisions: opts?.priorDecisions,
        requestDeeperRound: opts?.requestDeeperRound,
        mentionedPaths: richCtx.mentionedPaths.length > 0 ? richCtx.mentionedPaths : undefined,
      });
      setAlignment(res.alignment);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRun = async (alignedSpec?: AlignedSpecContract) => {
    if (!canRun) return;
    setBusy("run");
    setError("");
    try {
      if (releaseMode && singleRepoId) {
        const requirements = parseMilestoneRequirements(text);
        await api.createMilestone({
          repoId: singleRepoId,
          name: milestoneTitle.trim() || `Release ${version.trim()}`,
          targetVersion: version.trim().replace(/^v/, ""),
          requirements: requirements.length > 0 ? requirements : requirement ? [requirement] : [],
          maxBudgetUsdPerItem: Number(budget) > 0 ? Number(budget) : undefined,
          preferredModelId: modelId === "auto" ? undefined : modelId,
        });
        await onSubmitted("milestone");
      } else {
        const res = await api.submitIntake(buildPayload(alignedSpec));
        await onSubmitted(res.route);
      }
      dispatch({ type: "clear" });
      setSelectedSkillIds([]);
      richCtx.clearRichContext();
      setPlan(null);
      setAlignment(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="w-full space-y-3">
      <div
        onDragOver={richCtx.onDragOver}
        onDragLeave={richCtx.onDragLeave}
        onDrop={richCtx.onDrop}
        className="rounded-2xl border border-zinc-800/90 bg-zinc-900/75 p-4 shadow-xl shadow-black/30 focus-within:border-indigo-500/60 focus-within:ring-2 focus-within:ring-indigo-500/15 transition space-y-3"
      >
        <div className="relative">
          <textarea
            ref={textareaRef}
            rows={4}
            value={text}
            disabled={repos.length === 0}
            onPaste={richCtx.onPaste}
            onChange={(e) => onChangeText(e.target.value, e.target.selectionStart)}
            onClick={(e) => richCtx.syncCursorMention(text, e.currentTarget.selectionStart)}
            onKeyDown={(e) => {
              if (richCtx.onKeyDownIntercept(e)) {
                return;
              }
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleRun();
              } else if (
                e.key === "Escape" &&
                text.length > 0 &&
                isScaffoldOnlyText(text, allScaffolds)
              ) {
                e.preventDefault();
                e.stopPropagation();
                clearText();
              }
            }}
            placeholder={repo ? t("composer.placeholder") : t("composer.noRepo")}
            aria-label={t("composer.placeholder")}
            className="w-full min-h-[96px] resize-none bg-transparent pr-20 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none leading-relaxed"
          />
          {text.length > 0 && (
            <button
              type="button"
              onClick={clearText}
              aria-label={t("composer.clearText")}
              className="absolute right-0 top-0 inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800/80 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100 transition"
            >
              <X className="h-3 w-3" />
              {t("composer.clearText")}
            </button>
          )}
        </div>

        {repo && <RichContextStrip {...richCtx.stripProps} />}

        {alignment && (
          <AlignStudioCard
            alignment={alignment}
            busy={busy !== null}
            onDeepen={(decisions) =>
              void handleAlign({ priorDecisions: decisions, requestDeeperRound: true })
            }
            onLaunch={(contract) => void handleRun(contract)}
            onClose={() => setAlignment(null)}
          />
        )}

        {plan && (
          <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/5 px-3 py-2 text-xs space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
              <span className="font-semibold text-indigo-200">
                {t(planLabelKey(plan))}
                {plan.route === "epic_dag" && plan.epicPlan
                  ? ` · ${plan.epicPlan.subtasks.length} ${t("composer.plan.steps")}`
                  : ""}
              </span>
              <span className="text-zinc-300 truncate">{plan.title}</span>
            </div>
            <p className="text-zinc-400">{plan.rationale}</p>
            {(plan.singleSpec?.allowedPaths?.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-1">
                {plan.singleSpec?.allowedPaths.slice(0, 6).map((p) => (
                  <code
                    key={p}
                    className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-[10px] text-emerald-300"
                  >
                    {p}
                  </code>
                ))}
              </div>
            )}
          </div>
        )}

        {error && <div className="text-xs text-rose-400 break-words">{error}</div>}

        {/* Integrated context toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <div className="inline-flex items-center gap-1">
              <div className="inline-flex items-center gap-1.5 pl-2 rounded-full border border-zinc-800 bg-zinc-950/60">
                <FolderGit2 className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
                {selectedRepoId === "__all__" && repos.length > 0 && (
                  <span className="text-[10px] font-medium text-indigo-300">{t("projects.targetLabel")}:</span>
                )}
                <select
                  value={isCrossRepoScope ? selectedRepoId : (repo?.id ?? "")}
                  onChange={(e) => onSelectRepo(e.target.value)}
                  aria-label={t("header.repoSelect")}
                  className="bg-transparent py-1 pr-2 text-xs text-zinc-200 max-w-[220px] rounded-full"
                >
                  {repos.length === 0 ? (
                    <option value="">{t("header.noRepo")}</option>
                  ) : (
                    <>
                      {repos.length > 1 && (
                        <option value="__all__">✦ {t("crossRepo.composerAllBadge")}</option>
                      )}
                      {workspaceGroups.map((grp) => (
                        <option key={grp.id} value={grp.id}>
                          ⬡ {t("crossRepo.composerGroupBadge")
                            .replace("{name}", grp.name)
                            .replace("{n}", String(grp.members.length))}
                        </option>
                      ))}
                      {repos.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} · {r.baseBranch}
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </div>
              <button
                type="button"
                onClick={onOpenAddRepo}
                title={t("header.registerRepoTitle")}
                aria-label={t("header.registerRepoTitle")}
                className="p-1.5 rounded-full border border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:text-zinc-100 hover:border-zinc-700 transition"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            {repo && (
              <div
                role="radiogroup"
                aria-label={t("header.presetLabel")}
                className="inline-flex items-center rounded-full border border-zinc-800 bg-zinc-950/60 p-0.5"
              >
                {AUTONOMY_PRESETS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={activePreset === p}
                    title={t(`preset.${p}Desc` as TranslationKey)}
                    onClick={() => {
                      if (p !== activePreset) onChangeAutonomyPreset(repo.id, p);
                    }}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition ${
                      activePreset === p
                        ? PRESET_ACTIVE[p]
                        : "border-transparent text-zinc-500 hover:text-zinc-300"
                    }`}
                  >
                    {t(`preset.${p}` as TranslationKey)}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={() => dispatch({ type: "options_open", value: !optionsOpen })}
              aria-expanded={optionsOpen}
              aria-controls="composer-options"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium transition ${
                optionsOpen
                  ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-200"
                  : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              {t("composer.options")}
            </button>

            {repo && (
              <SkillPickerPill
                repoId={repo.id}
                selectedSkillIds={selectedSkillIds}
                onChangeSkillIds={setSelectedSkillIds}
              />
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <kbd className="hidden sm:inline text-[10px] text-zinc-600 font-mono">⌘⏎</kbd>
            {repos.length > 0 ? (
              <>
                <button
                  type="button"
                  disabled={!requirement || busy !== null || releaseMode}
                  title={t("align.btnTitle")}
                  onClick={() => void handleAlign()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 text-xs font-medium disabled:opacity-40 transition"
                >
                  {busy === "align" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Compass className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {t("align.btn")}
                </button>
                <button
                  type="button"
                  disabled={!requirement || busy !== null || releaseMode}
                  onClick={() => void handlePreview()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-zinc-700/80 bg-transparent hover:bg-zinc-800 text-zinc-300 text-xs font-medium disabled:opacity-40 transition"
                >
                  {busy === "preview" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {t("composer.preview")}
                </button>
                <button
                  type="button"
                  disabled={!canRun}
                  onClick={() => void handleRun()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold disabled:opacity-40 transition"
                >
                  {busy === "run" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {releaseMode ? t("composer.runRelease") : t("composer.run")}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onOpenAddRepo}
                className="px-4 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition"
              >
                {t("composer.addRepoCta")}
              </button>
            )}
          </div>
        </div>

        {optionsOpen && (
          <div
            id="composer-options"
            className="border-t border-zinc-800 pt-3 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs"
          >
            <div className="md:col-span-2 flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={releaseMode}
                  onChange={(e) => dispatch({ type: "release_checkbox", checked: e.target.checked })}
                  className="rounded border-zinc-700 bg-zinc-950 text-indigo-500"
                />
                {t("composer.releaseMode")}
              </label>
              {releaseMode && (
                <>
                  <input
                    value={version}
                    onChange={(e) => dispatch({ type: "version", value: e.target.value })}
                    placeholder="vX.Y.Z"
                    aria-label={t("milestone.versionLabel")}
                    className={`${INPUT_CLS} !w-28 font-mono ${versionOk ? "" : "border-rose-500/60"}`}
                  />
                  <input
                    value={milestoneTitle}
                    onChange={(e) => dispatch({ type: "milestone_title", value: e.target.value })}
                    placeholder={t("composer.milestoneTitle")}
                    className={`${INPUT_CLS} flex-1 min-w-[160px]`}
                  />
                  <span className="basis-full text-[11px] text-zinc-500">{t("composer.releaseHint")}</span>
                </>
              )}
            </div>
            <div>
              <label htmlFor="composer-scope" className="block text-zinc-400 mb-1">
                {t("composer.scopePaths")}
              </label>
              <input
                id="composer-scope"
                value={scopePaths}
                onChange={(e) => setScopePaths(e.target.value)}
                placeholder="packages/web/**, src/**"
                className={`${INPUT_CLS} font-mono`}
              />
              {scopeTokens.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <span className="text-[10px] text-zinc-500">{t("composer.scopeTokensHint")}</span>
                  {scopeTokens.map((tok) => (
                    <code
                      key={tok}
                      className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-[10px] text-emerald-300"
                    >
                      {tok}
                    </code>
                  ))}
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="composer-engine" className="block text-zinc-400 mb-1">
                  {t("composer.engine")}
                </label>
                <select
                  id="composer-engine"
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  className={INPUT_CLS}
                >
                  <option value="auto">{t("composer.engineAuto")}</option>
                  {modelProfiles
                    .filter((p) => p.ready && (!allowedRepoSet || allowedRepoSet.has(p.id)))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label htmlFor="composer-budget" className="block text-zinc-400 mb-1">
                  {t("composer.budget")}
                </label>
                <input
                  id="composer-budget"
                  type="number"
                  min="0"
                  step="0.5"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  placeholder="2.0"
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {repo && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {STARTERS.map(({ id, icon: Icon }) => {
            const active = activeStarter === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => toggleStarter(id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs transition ${
                  active
                    ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200"
                    : "border-zinc-800 bg-zinc-900/50 hover:bg-zinc-900 hover:border-zinc-700 text-zinc-400 hover:text-zinc-100"
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                {t(`composer.starter.${id}` as TranslationKey)}
                {active && <X className="w-3 h-3 opacity-80" aria-hidden="true" />}
              </button>
            );
          })}
          {(activeStarter !== null || requirement !== "" || releaseMode) && (
            <button
              type="button"
              onClick={clearComposer}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 text-xs transition"
            >
              <X className="w-3 h-3" aria-hidden="true" />
              {t("composer.starter.clear")}
            </button>
          )}
        </div>
      )}

      {repo && activeExamples.length > 0 && (
        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-zinc-400 mr-1">
            {t("composer.examples.label").replace("{repo}", repo.name)}:
          </span>
          {activeExamples.map((ex) => (
            <button
              key={ex.id}
              type="button"
              onClick={() => applyStarterExample(ex)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-[11px] text-indigo-200 transition"
            >
              <Sparkles className="w-3 h-3 text-indigo-400 shrink-0" aria-hidden="true" />
              <span>{locale === "zh" ? ex.labelZh : ex.labelEn}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
