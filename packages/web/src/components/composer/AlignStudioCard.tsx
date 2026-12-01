import { useEffect, useState } from "react";
import { Check, Compass, Loader2, Play, Sparkles, Wrench, X } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type {
  AlignedDecisionItem,
  AlignedSpecContract,
  DiscoveredSkillSummary,
  SpecAlignResult,
} from "../../types.ts";

export function finalizeAlignedContractFromSelections(
  alignment: SpecAlignResult,
  selectedAnswers: Record<string, string>,
  customNotes: Record<string, string>,
): { decisions: AlignedDecisionItem[]; contract: AlignedSpecContract } {
  const currentRoundDecisions: AlignedDecisionItem[] = [];
  for (const q of alignment.questions) {
    const chosen = selectedAnswers[q.id] ?? q.options[q.recommendedIndex] ?? q.options[0] ?? "";
    const extra = customNotes[q.id]?.trim() ?? "";
    const answer = extra ? (chosen ? `${chosen} (${extra})` : extra) : chosen;
    if (answer.trim()) {
      currentRoundDecisions.push({
        questionId: q.id,
        question: q.question,
        answer: answer.trim(),
        round: q.round,
      });
    }
  }

  const priorFiltered = alignment.draftContract.decisions.filter(
    (p) => !currentRoundDecisions.some((c) => c.questionId === p.questionId),
  );
  const allDecisions = [...priorFiltered, ...currentRoundDecisions];

  let lockedPaths = [...alignment.draftContract.lockedAllowedPaths];
  let route = alignment.draftContract.recommendedRoute;
  let template = alignment.draftContract.recommendedTemplate;
  let tddMode = Boolean(alignment.draftContract.recommendedTddMode);
  const criteria = [...alignment.draftContract.acceptanceCriteria];

  for (const d of currentRoundDecisions) {
    const ans = d.answer;
    if (ans.includes("(**)") || /全仓库|full repository/i.test(ans)) {
      lockedPaths = ["**"];
    }
    if (/Epic|多子任务/i.test(ans)) route = "epic_dag";
    if (/Strict|严格终审|严格审查/i.test(ans)) template = "strict";
    else if (/Fast|轻量快通/i.test(ans)) template = "fast";
    if (/TDD|测试锁/i.test(ans)) tddMode = true;
    const bullet = `[${d.questionId}] ${ans}`;
    if (!criteria.some((c) => c.includes(ans))) {
      criteria.push(bullet);
    }
  }

  return {
    decisions: allDecisions,
    contract: {
      ...alignment.draftContract,
      decisions: allDecisions,
      lockedAllowedPaths: lockedPaths,
      acceptanceCriteria: criteria.slice(0, 12),
      recommendedRoute: route,
      recommendedTemplate: template,
      ...(tddMode ? { recommendedTddMode: true } : {}),
      alignedAt: new Date().toISOString(),
    },
  };
}

interface AlignStudioCardProps {
  alignment: SpecAlignResult;
  busy: boolean;
  onDeepen: (decisions: AlignedDecisionItem[]) => void;
  onLaunch: (contract: AlignedSpecContract) => void;
  onClose: () => void;
}

export function AlignStudioCard({
  alignment,
  busy,
  onDeepen,
  onLaunch,
  onClose,
}: AlignStudioCardProps) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [customNotes, setCustomNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const q of alignment.questions) {
      next[q.id] = q.options[q.recommendedIndex] ?? q.options[0] ?? "";
    }
    setSelected((prev) => ({ ...next, ...prev }));
  }, [alignment]);

  const handleDeepenClick = () => {
    const { decisions } = finalizeAlignedContractFromSelections(alignment, selected, customNotes);
    onDeepen(decisions);
  };

  const handleLaunchClick = () => {
    const { contract } = finalizeAlignedContractFromSelections(alignment, selected, customNotes);
    onLaunch(contract);
  };

  return (
    <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/20 p-3.5 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Compass className="w-4 h-4 text-indigo-400 shrink-0" />
          <span className="font-semibold text-indigo-100">
            {t("align.title").replace("{round}", String(alignment.round))}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-700/80 bg-zinc-900/70 text-zinc-400 hover:text-zinc-100 text-[11px]"
        >
          <X className="w-3 h-3" />
          {t("align.closeBtn")}
        </button>
      </div>

      {alignment.draftContract.matchedFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-zinc-400">{t("align.probedFiles")}:</span>
          {alignment.draftContract.matchedFiles.slice(0, 6).map((f) => (
            <code
              key={f}
              className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-[10px] text-emerald-300 font-mono"
            >
              {f}
            </code>
          ))}
        </div>
      )}

      {alignment.draftContract.decisions.length > 0 && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-2 space-y-1">
          <div className="text-[10px] uppercase tracking-wide text-zinc-500 font-semibold">
            {t("align.priorDecisions")} ({alignment.draftContract.decisions.length})
          </div>
          {alignment.draftContract.decisions.map((d) => (
            <div key={d.questionId} className="text-[11px] text-zinc-300 truncate">
              <span className="text-emerald-400 mr-1">✓</span>
              <span className="text-zinc-500 font-mono mr-1">[{d.questionId}]</span>
              {d.answer}
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2.5">
        {alignment.questions.map((q, idx) => (
          <div
            key={q.id}
            className="rounded-lg border border-zinc-800/90 bg-zinc-950/80 p-2.5 space-y-2"
          >
            <div className="font-medium text-zinc-100">
              <span className="text-indigo-400 font-mono mr-1.5">Q{idx + 1}.</span>
              {q.question}
            </div>
            <div className="space-y-1.5">
              {q.options.map((opt, optIdx) => {
                const isSelected = selected[q.id] === opt;
                const isRec = optIdx === q.recommendedIndex;
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setSelected((prev) => ({ ...prev, [q.id]: opt }))}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-left transition ${
                      isSelected
                        ? "border-indigo-400 bg-indigo-500/20 text-indigo-100"
                        : "border-zinc-800 bg-zinc-900/50 text-zinc-300 hover:bg-zinc-900"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                          isSelected ? "border-indigo-300 bg-indigo-500 text-white" : "border-zinc-600"
                        }`}
                      >
                        {isSelected && <Check className="w-2.5 h-2.5" />}
                      </span>
                      <span className="leading-snug">{opt}</span>
                    </span>
                    {isRec && (
                      <span className="shrink-0 px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300">
                        ★ {t("align.recommended")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <input
              value={customNotes[q.id] ?? ""}
              onChange={(e) => setCustomNotes((prev) => ({ ...prev, [q.id]: e.target.value }))}
              placeholder={t("align.customPlaceholder")}
              className="w-full bg-zinc-900/80 border border-zinc-800 rounded-md px-2.5 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
            />
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {alignment.canDeepen && (
          <button
            type="button"
            disabled={busy}
            onClick={handleDeepenClick}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 text-xs font-medium disabled:opacity-40 transition"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {t("align.deepenBtn")}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={handleLaunchClick}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-40 transition"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
          {t("align.launchBtn")}
        </button>
      </div>
    </div>
  );
}

interface SkillPickerPillProps {
  repoId: string;
  selectedSkillIds: string[];
  onChangeSkillIds: (ids: string[]) => void;
}

export function SkillPickerPill({
  repoId,
  selectedSkillIds,
  onChangeSkillIds,
}: SkillPickerPillProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [skills, setSkills] = useState<DiscoveredSkillSummary[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !repoId) return;
    let cancelled = false;
    setLoading(true);
    api
      .listSkills(repoId)
      .then((res) => {
        if (!cancelled) setSkills(res.skills);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, repoId]);

  const qLower = query.trim().toLowerCase();
  const filtered = skills.filter(
    (s) =>
      !qLower ||
      s.name.toLowerCase().includes(qLower) ||
      s.description.toLowerCase().includes(qLower),
  );

  const toggleSkill = (id: string) => {
    if (selectedSkillIds.includes(id)) {
      onChangeSkillIds(selectedSkillIds.filter((x) => x !== id));
    } else {
      onChangeSkillIds([...selectedSkillIds, id]);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={t("composer.skillsTitle")}
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium transition ${
          selectedSkillIds.length > 0 || open
            ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
            : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:text-zinc-200"
        }`}
      >
        <Wrench className="w-3 h-3" aria-hidden="true" />
        {t("composer.skillsBtn")}
        {selectedSkillIds.length > 0 && (
          <span className="px-1.5 rounded-full bg-amber-500/30 text-[10px] font-mono">
            {selectedSkillIds.length}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1.5 z-30 w-80 rounded-xl border border-zinc-800 bg-zinc-950 p-2.5 shadow-2xl space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-zinc-400">{t("composer.skillsAutoHint")}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-zinc-500 hover:text-zinc-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("composer.skillsSearch")}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
          />
          <div className="max-h-52 overflow-y-auto space-y-1 pr-0.5">
            {loading ? (
              <div className="py-4 text-center text-zinc-500">…</div>
            ) : (
              filtered.slice(0, 30).map((s) => {
                const checked = selectedSkillIds.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleSkill(s.id)}
                    className={`w-full text-left rounded-lg border px-2.5 py-1.5 transition ${
                      checked
                        ? "border-amber-500/50 bg-amber-500/15 text-amber-100"
                        : "border-zinc-800/80 bg-zinc-900/50 hover:bg-zinc-900 text-zinc-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-mono font-semibold text-[11px] truncate">{s.name}</span>
                      <span className="text-[10px] px-1.5 rounded bg-zinc-800 text-zinc-400 shrink-0">
                        {s.scope === "repo" ? t("skillsMcp.scopeRepo") : t("skillsMcp.scopeGlobal")}
                      </span>
                    </div>
                    {s.description && (
                      <p className="text-[10px] text-zinc-400 line-clamp-2 mt-0.5">{s.description}</p>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
