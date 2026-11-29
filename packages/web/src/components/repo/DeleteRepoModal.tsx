import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, Trash2, X } from "lucide-react";
import { useI18n } from "../../i18n.tsx";
import type { RepoConfig } from "../../types.ts";

interface DeleteRepoModalProps {
  open: boolean;
  repo: RepoConfig | undefined;
  selfRepoRoot?: string;
  onClose: () => void;
  onConfirm: (options: { deleteDiskFiles: boolean; confirmRepoName?: string }) => Promise<void>;
}

function normalizePath(p?: string): string {
  return (p ?? "").trim().replace(/[\\/]+$/, "");
}

export function DeleteRepoModal({
  open,
  repo,
  selfRepoRoot,
  onClose,
  onConfirm,
}: DeleteRepoModalProps) {
  const { t } = useI18n();
  const [deleteDiskFiles, setDeleteDiskFiles] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setDeleteDiskFiles(false);
    setConfirmName("");
    setBusy(false);
    setError("");
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, repo?.id, onClose]);

  if (!open || !repo) return null;

  const isSelfHostRepo =
    Boolean(selfRepoRoot) && normalizePath(repo.rootPath) === normalizePath(selfRepoRoot);
  const canConfirm = !busy && (!deleteDiskFiles || (!isSelfHostRepo && confirmName.trim() === repo.name));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConfirm) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm({
        deleteDiskFiles,
        confirmRepoName: deleteDiskFiles ? confirmName.trim() : undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("repo.delete.modalTitle")}
    >
      <form
        onSubmit={submit}
        className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-rose-300">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <h2 className="text-sm font-semibold">{t("repo.delete.modalTitle")}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-zinc-500 hover:text-zinc-200 transition"
            aria-label={t("models.cancel")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-3 py-2.5 space-y-1 text-xs">
          <div className="font-semibold text-zinc-100">{repo.name}</div>
          <div className="font-mono text-[11px] text-zinc-400 break-all">{repo.rootPath}</div>
        </div>

        <p className="text-xs text-zinc-300 leading-relaxed">{t("repo.delete.summary")}</p>

        <div className="rounded-xl border border-rose-500/25 bg-rose-500/5 p-3 space-y-2.5">
          <label className="flex items-start gap-2 text-xs text-rose-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={deleteDiskFiles}
              disabled={isSelfHostRepo || busy}
              onChange={(e) => {
                setDeleteDiskFiles(e.target.checked);
                if (!e.target.checked) setConfirmName("");
              }}
              className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-rose-500"
            />
            <span>{t("repo.delete.diskCheckbox")}</span>
          </label>
          {isSelfHostRepo && (
            <p className="text-[11px] text-amber-300/90">{t("repo.delete.selfHostProtected")}</p>
          )}
          {deleteDiskFiles && !isSelfHostRepo && (
            <div className="space-y-1.5 pt-1">
              <label className="block text-[11px] text-rose-300">
                {t("repo.delete.confirmNameLabel").replace("{name}", repo.name)}
              </label>
              <input
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                placeholder={repo.name}
                className="w-full rounded-lg border border-rose-500/40 bg-zinc-950 px-3 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-rose-400"
              />
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 transition"
          >
            {t("models.cancel")}
          </button>
          <button
            type="submit"
            disabled={!canConfirm}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-xs font-medium text-white transition"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            {deleteDiskFiles ? t("repo.delete.confirmPurgeDisk") : t("repo.delete.confirmUnlink")}
          </button>
        </div>
      </form>
    </div>
  );
}
