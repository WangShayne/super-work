import { useCallback, useEffect, useState } from "react";
import { Award, RefreshCw, Sparkles } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type { ModelEmpiricalStats, RepoConfig } from "../../types.ts";
import { formatUsd } from "../../utils/superAgent.ts";

interface ModelLeaderboardPanelProps {
  repo?: RepoConfig;
}

function formatPct(rate: number, count: number): string {
  if (count <= 0) return "—";
  return `${Math.round(rate * 100)}% (${count})`;
}

function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return "—";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}

export function ModelLeaderboardPanel({ repo }: ModelLeaderboardPanelProps) {
  const { t } = useI18n();
  const [scope, setScope] = useState<"all" | "repo">("all");
  const [stats, setStats] = useState<ModelEmpiricalStats[]>([]);
  const [loading, setLoading] = useState(false);

  const effectiveRepoId = scope === "repo" && repo ? repo.id : undefined;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getModelLeaderboard(effectiveRepoId);
      setStats(res.stats);
    } catch {
      setStats([]);
    } finally {
      setLoading(false);
    }
  }, [effectiveRepoId]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeRows = stats.filter(
    (s) => s.implementRuns > 0 || s.reviewRuns > 0 || s.deliveredTickets > 0,
  );

  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/50 p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
            <Award className="w-3.5 h-3.5 text-amber-400" />
            {t("leaderboard.title")}
          </div>
          <p className="text-[11px] text-zinc-500 mt-0.5">{t("leaderboard.hint")}</p>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setScope("all")}
              className={`px-2 py-0.5 rounded-md transition ${
                scope === "all" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {t("leaderboard.scopeAll")}
            </button>
            {repo && (
              <button
                type="button"
                onClick={() => setScope("repo")}
                className={`px-2 py-0.5 rounded-md transition ${
                  scope === "repo"
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {t("leaderboard.scopeRepo").replace("{name}", repo.name)}
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            title={t("leaderboard.refresh")}
            aria-label={t("leaderboard.refresh")}
            className="p-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 disabled:opacity-40 transition"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {activeRows.length === 0 ? (
        <div className="rounded-lg border border-zinc-800/60 bg-zinc-900/30 px-3 py-2.5 text-[11px] text-zinc-500">
          {t("leaderboard.empty")}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-500">
                <th className="py-1.5 pr-3 font-medium">{t("leaderboard.colModel")}</th>
                <th className="py-1.5 px-2 font-medium">{t("leaderboard.colScore")}</th>
                <th className="py-1.5 px-2 font-medium">{t("leaderboard.colFirstPass")}</th>
                <th className="py-1.5 px-2 font-medium">{t("leaderboard.colReview")}</th>
                <th className="py-1.5 px-2 font-medium">{t("leaderboard.colDuration")}</th>
                <th className="py-1.5 px-2 font-medium">{t("leaderboard.colCost")}</th>
                <th className="py-1.5 pl-2 font-medium">{t("leaderboard.colDelivered")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {activeRows.map((row) => (
                <tr key={row.profileId} className="text-zinc-300">
                  <td className="py-1.5 pr-3 font-medium">
                    <div className="flex items-center gap-1.5">
                      <span>{row.profileName}</span>
                      <span className="text-[10px] font-mono text-zinc-500 uppercase">
                        {row.engine}
                      </span>
                    </div>
                  </td>
                  <td className="py-1.5 px-2 font-mono">
                    <span className="text-indigo-300 font-semibold">{row.compositeScore}</span>
                    {row.coldStart && (
                      <span className="ml-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 text-[10px] font-sans">
                        <Sparkles className="w-2.5 h-2.5" />
                        {t("leaderboard.coldStart")}
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 px-2 font-mono">
                    {formatPct(row.firstPassRate, row.implementRuns)}
                  </td>
                  <td className="py-1.5 px-2 font-mono">
                    {formatPct(row.reviewPassRate, row.reviewRuns)}
                  </td>
                  <td className="py-1.5 px-2 font-mono">{formatDuration(row.avgDurationMs)}</td>
                  <td className="py-1.5 px-2 font-mono">
                    {row.avgCostUsd > 0 ? formatUsd(row.avgCostUsd) : "$0"}
                  </td>
                  <td className="py-1.5 pl-2 font-mono">
                    {row.deliveredTickets} /{" "}
                    <span className={row.revertedTickets > 0 ? "text-rose-400" : "text-zinc-500"}>
                      {row.revertedTickets}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
