import { FolderGit2, GitFork, Layers, Plus } from "lucide-react";
import { useI18n } from "../../i18n.tsx";
import type { RepoConfig, WorkspaceGroup } from "../../types.ts";
import { ALL_PROJECTS_ID, type RepoLiveStats } from "../../utils/multiProject.ts";

interface ProjectCapsuleBarProps {
  repos: RepoConfig[];
  workspaceGroups?: WorkspaceGroup[];
  selectedRepoId: string;
  allowAllProjects?: boolean;
  statsByRepo: Map<string, RepoLiveStats>;
  totalStats: RepoLiveStats;
  onSelectRepo: (id: string) => void;
  onOpenAddRepo: () => void;
}

export function ProjectCapsuleBar({
  repos,
  workspaceGroups = [],
  selectedRepoId,
  allowAllProjects = true,
  statsByRepo,
  totalStats,
  onSelectRepo,
  onOpenAddRepo,
}: ProjectCapsuleBarProps) {
  const { t } = useI18n();
  if (repos.length === 0) return null;

  const isAllSelected = allowAllProjects && selectedRepoId === ALL_PROJECTS_ID;

  return (
    <div
      role="navigation"
      aria-label={t("projects.barLabel")}
      className="border-b border-zinc-800/60 bg-zinc-950/70 backdrop-blur-sm"
    >
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        {allowAllProjects && repos.length > 1 && (
          <button
            type="button"
            onClick={() => onSelectRepo(ALL_PROJECTS_ID)}
            aria-pressed={isAllSelected}
            className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-medium transition ${
              isAllSelected
                ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-100 shadow-sm"
                : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700"
            }`}
          >
            <Layers className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
            <span>{t("projects.all")}</span>
            <span className="text-[10px] font-mono text-zinc-500">{repos.length}</span>
            {totalStats.workingCount > 0 && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-mono">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" aria-hidden="true" />
                {totalStats.workingCount}
              </span>
            )}
            {totalStats.pendingInboxCount > 0 && (
              <span className="px-1.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[10px] font-mono">
                {totalStats.pendingInboxCount}
              </span>
            )}
          </button>
        )}

        {allowAllProjects &&
          workspaceGroups.map((grp) => {
            const active = selectedRepoId === grp.id;
            return (
              <button
                key={grp.id}
                type="button"
                onClick={() => onSelectRepo(grp.id)}
                aria-pressed={active}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-medium transition ${
                  active
                    ? "border-violet-500/50 bg-violet-500/15 text-violet-100 shadow-sm"
                    : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700"
                }`}
              >
                <GitFork className="w-3.5 h-3.5 text-violet-400" aria-hidden="true" />
                <span className="max-w-[140px] truncate">{grp.name}</span>
                <span className="text-[10px] font-mono text-violet-300/80">
                  {grp.members.length}
                </span>
              </button>
            );
          })}

        {repos.map((r) => {
          const active = !isAllSelected && selectedRepoId === r.id;
          const st = statsByRepo.get(r.id) ?? { workingCount: 0, pendingInboxCount: 0, totalTickets: 0 };
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => onSelectRepo(r.id)}
              aria-pressed={active}
              title={`${r.name} (${r.baseBranch}) · ${r.rootPath}`}
              className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-medium transition ${
                active
                  ? "border-emerald-500/45 bg-emerald-500/15 text-zinc-100 shadow-sm"
                  : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700"
              }`}
            >
              <FolderGit2
                className={`w-3.5 h-3.5 ${active ? "text-emerald-400" : "text-zinc-500"}`}
                aria-hidden="true"
              />
              <span className="max-w-[150px] truncate">{r.name}</span>
              <span className="text-[10px] font-mono text-zinc-500">{r.baseBranch}</span>
              {st.workingCount > 0 && (
                <span
                  title={t("projects.runningBadge").replace("{n}", String(st.workingCount))}
                  className="inline-flex items-center gap-1 px-1.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-mono"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" aria-hidden="true" />
                  {st.workingCount}
                </span>
              )}
              {st.pendingInboxCount > 0 && (
                <span
                  title={t("projects.pendingBadge").replace("{n}", String(st.pendingInboxCount))}
                  className="px-1.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[10px] font-mono"
                >
                  {st.pendingInboxCount}
                </span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onOpenAddRepo}
          title={t("header.registerRepoTitle")}
          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-dashed border-zinc-800 hover:border-zinc-600 text-xs text-zinc-400 hover:text-zinc-200 transition"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{t("projects.addShort")}</span>
        </button>
      </div>
    </div>
  );
}
