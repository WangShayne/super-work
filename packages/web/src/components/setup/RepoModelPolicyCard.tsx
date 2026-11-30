import { useEffect, useState } from "react";
import { AlertTriangle, Lock, RotateCcw } from "lucide-react";
import type { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type {
  PublicModelProfile,
  PublicSetupStatus,
  RepoConfig,
  WorkerEngineId,
} from "../../types.ts";
import { profileEngine } from "./modelTemplates.ts";

type RepoPatch = Parameters<typeof api.patchRepo>[1];

interface RepoModelPolicyCardProps {
  repo: RepoConfig;
  setupStatus: PublicSetupStatus;
  onPatchRepo: (repoId: string, patch: RepoPatch) => Promise<void>;
}

const SELECT_CLS =
  "w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500";

export function RepoModelPolicyCard({
  repo,
  setupStatus,
  onPatchRepo,
}: RepoModelPolicyCardProps) {
  const { t } = useI18n();
  const cfg = setupStatus.config;
  const profiles = cfg.modelProfiles ?? [];
  const readyProfiles = profiles.filter((p) => p.ready);

  const [controlId, setControlId] = useState<string>(repo.controlModelId ?? "inherit");
  const [implementId, setImplementId] = useState<string>(repo.implementModelId ?? "inherit");
  const [reviewId, setReviewId] = useState<string>(repo.reviewModelId ?? "inherit");
  const [enforceAllowlist, setEnforceAllowlist] = useState<boolean>(
    Boolean(repo.enforceModelAllowlist),
  );
  const [allowedIds, setAllowedIds] = useState<string[]>(repo.allowedModelIds ?? []);
  const [busy, setBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [errNotice, setErrNotice] = useState<string | null>(null);

  useEffect(() => {
    setControlId(repo.controlModelId ?? "inherit");
    setImplementId(repo.implementModelId ?? "inherit");
    setReviewId(repo.reviewModelId ?? "inherit");
    setEnforceAllowlist(Boolean(repo.enforceModelAllowlist));
    setAllowedIds(repo.allowedModelIds ?? []);
    setSavedNotice(null);
    setErrNotice(null);
  }, [
    repo.id,
    repo.controlModelId,
    repo.implementModelId,
    repo.reviewModelId,
    repo.enforceModelAllowlist,
    repo.allowedModelIds,
  ]);

  const resolveDisplayName = (
    id: string | undefined,
    fallbackSpecial: "heuristic" | "autoImplement" | "autoReview",
  ) => {
    const clean = id || (fallbackSpecial === "heuristic" ? "heuristic" : "auto");
    if (clean === "heuristic") return t("models.roles.heuristic");
    if (clean === "auto") {
      return fallbackSpecial === "autoReview"
        ? t("models.roles.autoReview")
        : t("models.roles.autoImplement");
    }
    return profiles.find((p) => p.id === clean)?.name ?? clean;
  };

  const selectableProfiles = enforceAllowlist
    ? readyProfiles.filter((p) => allowedIds.includes(p.id))
    : readyProfiles;

  const toggleAllowed = (profileId: string) => {
    setAllowedIds((prev) =>
      prev.includes(profileId) ? prev.filter((x) => x !== profileId) : [...prev, profileId],
    );
  };

  const engineForProfile = (id: string): WorkerEngineId | undefined => {
    if (id === "inherit" || id === "auto" || id === "heuristic") return undefined;
    const p = profiles.find((item) => item.id === id);
    return p ? (profileEngine(p) as WorkerEngineId) : undefined;
  };

  const handleSave = async () => {
    setBusy(true);
    setSavedNotice(null);
    setErrNotice(null);
    try {
      const implEng = engineForProfile(implementId);
      const revEng = engineForProfile(reviewId);
      await onPatchRepo(repo.id, {
        controlModelId: controlId === "inherit" ? null : controlId,
        implementModelId: implementId === "inherit" ? null : implementId,
        reviewModelId: reviewId === "inherit" ? null : reviewId,
        ...(implEng
          ? { preferredImplementEngine: implEng }
          : implementId === "auto"
            ? { preferredImplementEngine: "auto" }
            : {}),
        ...(revEng ? { preferredReviewEngine: revEng } : {}),
        enforceModelAllowlist: enforceAllowlist,
        allowedModelIds: allowedIds,
      });
      setSavedNotice(t("settings.saved"));
    } catch (err) {
      setErrNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResetInherit = async () => {
    setControlId("inherit");
    setImplementId("inherit");
    setReviewId("inherit");
    setEnforceAllowlist(false);
    setAllowedIds([]);
    setBusy(true);
    setSavedNotice(null);
    setErrNotice(null);
    try {
      await onPatchRepo(repo.id, {
        controlModelId: null,
        implementModelId: null,
        reviewModelId: null,
        enforceModelAllowlist: false,
        allowedModelIds: [],
      });
      setSavedNotice(t("settings.saved"));
    } catch (err) {
      setErrNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const renderRoleOptions = (
    globalName: string,
    specialId: "heuristic" | "auto",
    specialLabel: string,
    list: PublicModelProfile[],
  ) => (
    <>
      <option value="inherit">
        {t("repoModels.inheritGlobal").replace("{name}", globalName)}
      </option>
      <option value={specialId}>{specialLabel}</option>
      {list.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
          {p.model ? ` (${p.model})` : ""}
        </option>
      ))}
    </>
  );

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
            {enforceAllowlist && <Lock className="w-3.5 h-3.5 text-amber-400" />}
            {t("repoModels.title")} · <span className="text-indigo-300 font-mono">{repo.name}</span>
          </h3>
          <p className="text-[11px] text-zinc-500 mt-0.5">{t("repoModels.hint")}</p>
        </div>
      </div>

      {/* Role overrides */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div>
          <label className="block text-zinc-400 mb-1">{t("repoModels.controlLabel")}</label>
          <select
            value={controlId}
            onChange={(e) => setControlId(e.target.value)}
            className={SELECT_CLS}
          >
            {renderRoleOptions(
              resolveDisplayName(cfg.controlModelId, "heuristic"),
              "heuristic",
              t("models.roles.heuristic"),
              selectableProfiles,
            )}
          </select>
        </div>

        <div>
          <label className="block text-zinc-400 mb-1">{t("repoModels.implementLabel")}</label>
          <select
            value={implementId}
            onChange={(e) => setImplementId(e.target.value)}
            className={SELECT_CLS}
          >
            {renderRoleOptions(
              resolveDisplayName(cfg.implementModelId, "autoImplement"),
              "auto",
              t("models.roles.autoImplement"),
              selectableProfiles,
            )}
          </select>
        </div>

        <div>
          <label className="block text-zinc-400 mb-1">{t("repoModels.reviewLabel")}</label>
          <select
            value={reviewId}
            onChange={(e) => setReviewId(e.target.value)}
            className={SELECT_CLS}
          >
            {renderRoleOptions(
              resolveDisplayName(cfg.reviewModelId, "autoReview"),
              "auto",
              t("models.roles.autoReview"),
              selectableProfiles,
            )}
          </select>
        </div>
      </div>

      {/* Strict Compliance Allowlist Lock */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 space-y-2.5">
        <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={enforceAllowlist}
            onChange={(e) => setEnforceAllowlist(e.target.checked)}
            className="rounded border-zinc-700 bg-zinc-900 text-indigo-500"
          />
          <span className="font-medium">{t("repoModels.allowlistToggle")}</span>
        </label>

        {enforceAllowlist && (
          <div className="space-y-2 pt-1">
            <p className="text-[11px] text-zinc-400">{t("repoModels.allowlistHint")}</p>
            <div className="flex flex-wrap gap-1.5">
              {readyProfiles.map((p) => {
                const checked = allowedIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleAllowed(p.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition ${
                      checked
                        ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                        : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      readOnly
                      className="pointer-events-none"
                    />
                    <span>{p.name}</span>
                    <span className="text-[10px] font-mono text-zinc-500">
                      {p.kind === "api" ? p.apiProtocol : "CLI"}
                    </span>
                  </button>
                );
              })}
            </div>
            {allowedIds.length === 0 && (
              <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{t("repoModels.allowlistEmptyWarn")}</span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSave()}
          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-40 transition"
        >
          {t("modal.repoSettings.save")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleResetInherit()}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 text-xs disabled:opacity-40 transition"
        >
          <RotateCcw className="w-3 h-3" />
          {t("repoModels.resetInherit")}
        </button>
        {savedNotice && <span className="text-xs text-emerald-400">{savedNotice}</span>}
        {errNotice && <span className="text-xs text-rose-400">{errNotice}</span>}
      </div>
    </section>
  );
}
