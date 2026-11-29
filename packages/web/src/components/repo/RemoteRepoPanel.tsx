import { useState } from "react";
import { CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n, type TranslationKey } from "../../i18n.tsx";
import type { AutonomyPreset, RemoteGitAuth, RepoConfig, VerifyRemoteResponse } from "../../types.ts";
import { AUTONOMY_PRESETS } from "../../utils/superAgent.ts";
import { PathPickerField, REPO_FIELD } from "./PathPickerField.tsx";

type AuthMode = RemoteGitAuth["mode"];
const AUTH_MODES: Array<{ mode: AuthMode; label: TranslationKey }> = [
  { mode: "system", label: "modal.repo.authSystem" },
  { mode: "token", label: "modal.repo.authToken" },
  { mode: "ssh_key", label: "modal.repo.authSsh" },
];

interface RemoteRepoPanelProps {
  onClose: () => void;
  onImported: (repo: RepoConfig) => Promise<void>;
}

/** Remote tab: verify identity via ls-remote, then clone/pull and register the repository. */
export function RemoteRepoPanel({ onClose, onImported }: RemoteRepoPanelProps) {
  const { t } = useI18n();
  const [remoteUrl, setRemoteUrl] = useState("");
  const [mode, setMode] = useState<AuthMode>("system");
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [sshKeyPath, setSshKeyPath] = useState("");
  const [verified, setVerified] = useState<VerifyRemoteResponse | null>(null);
  const [branch, setBranch] = useState("");
  const [targetDir, setTargetDir] = useState("");
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<AutonomyPreset>("smart");
  const [insecureTls, setInsecureTls] = useState(false);
  const [saveGitlabConnection, setSaveGitlabConnection] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");

  const auth = (): RemoteGitAuth =>
    mode === "token"
      ? { mode, username: username.trim() || undefined, token }
      : mode === "ssh_key"
        ? { mode, sshKeyPath: sshKeyPath.trim() }
        : { mode: "system" };

  const verify = async () => {
    if (!remoteUrl.trim()) return;
    setVerifying(true);
    setError("");
    setVerified(null);
    try {
      const res = await api.verifyRemote({
        remoteUrl: remoteUrl.trim(),
        auth: auth(),
        insecureTls,
      });
      setVerified(res);
      if (res.ok) {
        setBranch(res.defaultBranch ?? "");
        if (!targetDir.trim()) setTargetDir(res.suggestedTargetDir);
        if (!name.trim()) setName(res.repoName);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!remoteUrl.trim() || !targetDir.trim()) return;
    setImporting(true);
    setError("");
    try {
      const res = await api.cloneOrPull({
        remoteUrl: remoteUrl.trim(),
        auth: auth(),
        targetDir: targetDir.trim(),
        branch: branch || undefined,
        name: name.trim() || undefined,
        autonomyPreset: preset,
        insecureTls,
        saveGitlabConnection: mode === "token" && saveGitlabConnection,
      });
      setToken("");
      await onImported(res.repo);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3 text-xs">
      <div>
        <label className="block text-zinc-400 mb-1">{t("modal.repo.remoteUrl")}</label>
        <input
          required
          value={remoteUrl}
          onChange={(e) => {
            setRemoteUrl(e.target.value);
            setVerified(null);
          }}
          placeholder={t("modal.repo.remoteUrlPlaceholder")}
          className={`${REPO_FIELD} font-mono`}
        />
      </div>

      <div>
        <label className="block text-zinc-400 mb-1">{t("modal.repo.authMode")}</label>
        <div role="group" className="grid grid-cols-3 gap-1.5">
          {AUTH_MODES.map((a) => (
            <button
              key={a.mode}
              type="button"
              aria-pressed={mode === a.mode}
              onClick={() => {
                setMode(a.mode);
                setVerified(null);
              }}
              className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium transition ${
                mode === a.mode
                  ? "border-indigo-500/50 bg-indigo-500/20 text-indigo-100"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {t(a.label)}
            </button>
          ))}
        </div>
      </div>

      {mode === "token" && (
        <div className="space-y-2">
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={t("modal.repo.username")}
            autoComplete="off"
            className={REPO_FIELD}
          />
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={t("modal.repo.tokenLabel")}
            autoComplete="off"
            className={`${REPO_FIELD} font-mono`}
          />
          <div className="inline-flex items-center gap-1.5 text-zinc-500">
            <ShieldCheck className="w-3 h-3" />
            {t("modal.repo.tokenHint")}
          </div>
          {!/github\.com/i.test(remoteUrl) && (
            <label className="flex items-start gap-2 text-[11px] text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={saveGitlabConnection}
                onChange={(e) => setSaveGitlabConnection(e.target.checked)}
                className="mt-0.5 rounded border-zinc-700 bg-zinc-950 text-indigo-500"
              />
              <span>{t("gitlab.saveSharedToken")}</span>
            </label>
          )}
        </div>
      )}
      {!/github\.com/i.test(remoteUrl) && /^https:\/\//i.test(remoteUrl.trim()) && (
        <label className="inline-flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
          <input
            type="checkbox"
            checked={insecureTls}
            onChange={(e) => setInsecureTls(e.target.checked)}
            className="rounded border-zinc-700 bg-zinc-950 text-indigo-500"
          />
          <span>{t("gitlab.insecureTlsLabel")}</span>
        </label>
      )}
      {verified?.matchedGitlabConnectionName && (
        <div className="text-[11px] text-emerald-300 font-mono">
          {t("gitlab.matchedConn").replace("{name}", verified.matchedGitlabConnectionName)}
        </div>
      )}
      {mode === "ssh_key" && (
        <PathPickerField
          value={sshKeyPath}
          onChange={setSshKeyPath}
          placeholder={t("modal.repo.sshKeyPath")}
        />
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={verifying || !remoteUrl.trim()}
          onClick={() => void verify()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 disabled:opacity-40"
        >
          {verifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
          {t("modal.repo.verify")}
        </button>
        {verified?.ok && (
          <>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-200 text-[11px]">
              <CheckCircle2 className="w-3 h-3" />
              {t("modal.repo.verified")} · {verified.latencyMs} ms
            </span>
            <select
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              aria-label={t("modal.repo.branch")}
              className="bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-zinc-100 font-mono"
            >
              {verified.branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                  {b === verified.defaultBranch ? ` (${t("modal.repo.defaultBranch")})` : ""}
                </option>
              ))}
            </select>
          </>
        )}
        {verified && !verified.ok && (
          <span className="text-rose-400 break-words">{verified.error}</span>
        )}
      </div>

      <div>
        <label className="block text-zinc-400 mb-1">{t("modal.repo.targetDir")}</label>
        <PathPickerField value={targetDir} onChange={setTargetDir} placeholder="/Users/you/work/my-service" />
      </div>

      <div>
        <label className="block text-zinc-400 mb-1">{t("modal.repo.name")}</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("modal.repo.namePlaceholder")}
          className={REPO_FIELD}
        />
      </div>

      <div role="group" className="grid grid-cols-3 gap-1.5">
        {AUTONOMY_PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={preset === p}
            onClick={() => setPreset(p)}
            className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium transition ${
              preset === p
                ? "border-indigo-500/50 bg-indigo-500/20 text-indigo-100"
                : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {t(`preset.${p}` as TranslationKey)}
          </button>
        ))}
      </div>

      {error && <div className="text-rose-400 break-words">{error}</div>}

      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1.5 rounded-lg border border-zinc-800 text-zinc-400 hover:text-zinc-200"
        >
          {t("modal.repo.cancel")}
        </button>
        <button
          type="submit"
          disabled={importing || !remoteUrl.trim() || !targetDir.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-50"
        >
          {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {importing ? t("modal.repo.cloning") : t("modal.repo.cloneImport")}
        </button>
      </div>
    </form>
  );
}
