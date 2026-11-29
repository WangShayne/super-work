import { useState } from "react";
import { CheckCircle2, Loader2, Plus, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type { PublicGitLabHostConnection, PublicSetupStatus } from "../../types.ts";

interface GitLabConnectionsCardProps {
  setupStatus: PublicSetupStatus;
  onSetupSaved: (next: PublicSetupStatus) => void | Promise<void>;
}

interface ConnectionDraft {
  id?: string;
  name: string;
  hostUrl: string;
  accessToken: string;
  insecureTls: boolean;
  hasAccessToken: boolean;
  maskedAccessToken?: string;
}

const INPUT =
  "w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500";

export function GitLabConnectionsCard({ setupStatus, onSetupSaved }: GitLabConnectionsCardProps) {
  const { t } = useI18n();
  const connections = setupStatus.config.gitlabConnections ?? [];
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testMap, setTestMap] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [error, setError] = useState("");

  const openNew = () => {
    setError("");
    setDraft({
      name: "",
      hostUrl: "https://",
      accessToken: "",
      insecureTls: false,
      hasAccessToken: false,
    });
  };

  const openEdit = (c: PublicGitLabHostConnection) => {
    setError("");
    setDraft({
      id: c.id,
      name: c.name,
      hostUrl: c.hostUrl,
      accessToken: "",
      insecureTls: Boolean(c.insecureTls),
      hasAccessToken: c.hasAccessToken,
      maskedAccessToken: c.maskedAccessToken,
    });
  };

  const saveDraft = async () => {
    if (!draft || !draft.hostUrl.trim()) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.configureSetup({
        syncRepos: false,
        gitlabConnections: [
          {
            ...(draft.id ? { id: draft.id } : {}),
            name: draft.name.trim() || undefined,
            hostUrl: draft.hostUrl.trim(),
            ...(draft.accessToken.trim() ? { accessToken: draft.accessToken.trim() } : {}),
            insecureTls: draft.insecureTls,
            enabled: true,
          },
        ],
      });
      await onSetupSaved(next);
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const removeConnection = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      const next = await api.configureSetup({
        syncRepos: false,
        deleteGitlabConnectionIds: [id],
      });
      await onSetupSaved(next);
      if (draft?.id === id) setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const runTest = async (target: {
    key: string;
    id?: string;
    hostUrl: string;
    accessToken?: string;
    insecureTls?: boolean;
    useSavedToken?: boolean;
  }) => {
    setTestingId(target.key);
    try {
      const res = await api.testGitlabConnection({
        id: target.id,
        hostUrl: target.hostUrl,
        accessToken: target.accessToken,
        insecureTls: target.insecureTls,
        useSavedToken: target.useSavedToken,
      });
      setTestMap((prev) => ({ ...prev, [target.key]: { ok: res.ok, text: res.message } }));
    } catch (err) {
      setTestMap((prev) => ({
        ...prev,
        [target.key]: { ok: false, text: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-zinc-400">{t("gitlab.cardHint")}</p>
        <button
          type="button"
          disabled={busy}
          onClick={openNew}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-500/45 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 text-[11px] transition"
        >
          <Plus className="w-3.5 h-3.5" />
          {t("gitlab.addBtn")}
        </button>
      </div>

      {connections.length === 0 && !draft && (
        <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-3 text-[11px] text-zinc-500">
          {t("gitlab.empty")}
        </div>
      )}

      {connections.map((c) => {
        const testRes = testMap[c.id];
        return (
          <div
            key={c.id}
            className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-zinc-100">{c.name}</span>
                  <span className="font-mono text-[11px] text-zinc-400 truncate">{c.hostUrl}</span>
                  {c.insecureTls && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-300">
                      <ShieldAlert className="w-3 h-3" />
                      {t("gitlab.insecureBadge")}
                    </span>
                  )}
                </div>
                <div className="text-[10px] font-mono text-zinc-500 mt-0.5">
                  {c.hasAccessToken
                    ? `${t("gitlab.tokenSaved")}: ${c.maskedAccessToken ?? "****"}`
                    : t("gitlab.tokenMissing")}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={testingId === c.id || busy}
                  onClick={() =>
                    void runTest({
                      key: c.id,
                      id: c.id,
                      hostUrl: c.hostUrl,
                      insecureTls: c.insecureTls,
                      useSavedToken: c.hasAccessToken,
                    })
                  }
                  className="px-2.5 py-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200"
                >
                  {testingId === c.id ? <Loader2 className="w-3 h-3 animate-spin" /> : t("models.test")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => openEdit(c)}
                  className="px-2.5 py-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200"
                >
                  {t("models.edit")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void removeConnection(c.id)}
                  className="p-1 rounded-md border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300"
                  aria-label={t("models.delete")}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {testRes && (
              <div
                className={`flex items-center gap-1.5 text-[11px] ${
                  testRes.ok ? "text-emerald-300" : "text-rose-300"
                }`}
              >
                {testRes.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                <span>{testRes.text}</span>
              </div>
            )}
          </div>
        );
      })}

      {draft && (
        <div className="rounded-xl border border-indigo-500/35 bg-zinc-900/70 p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="block">
              <span className="block text-zinc-400 mb-1">{t("gitlab.nameLabel")}</span>
              <input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="Company GitLab"
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="block text-zinc-400 mb-1">{t("gitlab.hostUrlLabel")}</span>
              <input
                value={draft.hostUrl}
                onChange={(e) => setDraft({ ...draft, hostUrl: e.target.value })}
                placeholder="https://gitlab.company.internal"
                className={`${INPUT} font-mono`}
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="block text-zinc-400 mb-1">
                {t("gitlab.tokenLabel")}
                {draft.hasAccessToken && (
                  <span className="ml-2 font-mono text-emerald-400">
                    ({draft.maskedAccessToken} · {t("setup.apiKeySavedHint")})
                  </span>
                )}
              </span>
              <input
                type="password"
                autoComplete="off"
                value={draft.accessToken}
                onChange={(e) => setDraft({ ...draft, accessToken: e.target.value })}
                placeholder="glpat-..."
                className={`${INPUT} font-mono`}
              />
            </label>
          </div>

          <label className="inline-flex items-center gap-2 text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.insecureTls}
              onChange={(e) => setDraft({ ...draft, insecureTls: e.target.checked })}
              className="rounded border-zinc-700 bg-zinc-950 text-indigo-500"
            />
            <span>{t("gitlab.insecureTlsLabel")}</span>
          </label>

          {testMap.__draft && (
            <div
              className={`flex items-center gap-1.5 text-[11px] ${
                testMap.__draft.ok ? "text-emerald-300" : "text-rose-300"
              }`}
            >
              {testMap.__draft.ok ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <XCircle className="w-3.5 h-3.5" />
              )}
              <span>{testMap.__draft.text}</span>
            </div>
          )}

          {error && <div className="text-[11px] text-rose-400">{error}</div>}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testingId === "__draft" || busy || !draft.hostUrl.trim()}
              onClick={() =>
                void runTest({
                  key: "__draft",
                  id: draft.id,
                  hostUrl: draft.hostUrl.trim(),
                  accessToken: draft.accessToken.trim() || undefined,
                  insecureTls: draft.insecureTls,
                  useSavedToken: draft.hasAccessToken && !draft.accessToken.trim(),
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200"
            >
              {testingId === "__draft" && <Loader2 className="w-3 h-3 animate-spin" />}
              {t("models.testConnection")}
            </button>
            <button
              type="button"
              disabled={busy || !draft.hostUrl.trim()}
              onClick={() => void saveDraft()}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40"
            >
              {t("modal.repoSettings.save")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setDraft(null)}
              className="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-200"
            >
              {t("models.cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
