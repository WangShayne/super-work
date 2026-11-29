import { useCallback, useEffect, useState } from "react";
import { ArrowUp, Folder, GitBranch, Home, Loader2 } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type { BrowseDirsResponse } from "../../types.ts";

interface FolderBrowserPanelProps {
  initialPath?: string;
  onSelect: (path: string) => void;
}

/** Embedded server-side directory browser: breadcrumb, up/home jumps, .git badge, one-click select. */
export function FolderBrowserPanel({ initialPath, onSelect }: FolderBrowserPanelProps) {
  const { t } = useI18n();
  const [data, setData] = useState<BrowseDirsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (path?: string) => {
    setLoading(true);
    setError("");
    try {
      setData(await api.browseDirs(path));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(initialPath?.trim() || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const crumbs = data ? data.currentPath.split(/[\\/]/).filter(Boolean) : [];
  const sep = data?.currentPath.includes("\\") ? "\\" : "/";
  const crumbPath = (i: number) => {
    const joined = crumbs.slice(0, i + 1).join(sep);
    return sep === "/" ? `/${joined}` : joined;
  };

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2 space-y-2">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={!data?.parentPath || loading}
          onClick={() => data?.parentPath && void load(data.parentPath)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-700 text-zinc-300 disabled:opacity-40"
        >
          <ArrowUp className="w-3 h-3" />
          {t("modal.repo.dirUp")}
        </button>
        <button
          type="button"
          disabled={!data || loading}
          onClick={() => data && void load(data.homePath)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-700 text-zinc-300 disabled:opacity-40"
        >
          <Home className="w-3 h-3" />
          {t("modal.repo.dirHome")}
        </button>
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />}
        <button
          type="button"
          disabled={!data}
          onClick={() => data && onSelect(data.currentPath)}
          className="ml-auto px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40"
        >
          {t("modal.repo.useThisDir")}
        </button>
      </div>
      {data && (
        <div className="flex flex-wrap items-center gap-0.5 font-mono text-[11px] text-zinc-400">
          {crumbs.map((c, i) => (
            <button
              key={`${i}-${c}`}
              type="button"
              onClick={() => void load(crumbPath(i))}
              className="hover:text-indigo-300"
            >
              {sep}
              {c}
            </button>
          ))}
        </div>
      )}
      {error && <div className="text-rose-400 break-words">{error}</div>}
      <ul className="max-h-44 overflow-auto divide-y divide-zinc-800/60">
        {data?.entries.length === 0 && !loading && (
          <li className="px-2 py-1.5 text-zinc-500">{t("modal.repo.dirEmpty")}</li>
        )}
        {data?.entries.map((e) => (
          <li key={e.path}>
            <button
              type="button"
              onClick={() => void load(e.path)}
              className="w-full flex items-center gap-2 px-2 py-1.5 text-left text-zinc-200 hover:bg-zinc-800/70"
            >
              <Folder className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
              <span className="truncate">{e.name}</span>
              {e.isGitRepo && (
                <span className="ml-auto inline-flex items-center gap-1 px-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-[10px]">
                  <GitBranch className="w-2.5 h-2.5" />
                  git
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
