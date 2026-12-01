import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  Loader2,
  MessageSquare,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  Smartphone,
  Trash2,
  Wifi,
} from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type {
  ImAuditLogEntry,
  ImBotPlatform,
  ImChannelRuntimeStatus,
  PocketPairingChallenge,
  PocketStatusSummary,
  PublicImChannelConfig,
  RepoConfig,
} from "../../types.ts";

interface PocketAndImStudioProps {
  repos: RepoConfig[];
}

const INPUT_CLS =
  "w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500";

function SwitchToggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer select-none">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative w-8 h-[18px] rounded-full transition disabled:opacity-50 ${
          checked ? "bg-indigo-500" : "bg-zinc-700"
        }`}
      >
        <span
          className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white transition-all ${
            checked ? "left-[16px]" : "left-0.5"
          }`}
        />
      </button>
      <span>{label}</span>
    </label>
  );
}

export function PocketAndImStudio({ repos }: PocketAndImStudioProps) {
  const { t } = useI18n();
  const [pocket, setPocket] = useState<PocketStatusSummary | null>(null);
  const [challenge, setChallenge] = useState<PocketPairingChallenge | null>(null);
  const [selectedEndpointUrl, setSelectedEndpointUrl] = useState("");
  const [customUrl, setCustomUrl] = useState("");
  const [pocketBusy, setPocketBusy] = useState(false);

  const [channels, setChannels] = useState<PublicImChannelConfig[]>([]);
  const [statuses, setStatuses] = useState<ImChannelRuntimeStatus[]>([]);
  const [auditLogs, setAuditLogs] = useState<ImAuditLogEntry[]>([]);
  const [addingIm, setAddingIm] = useState(false);
  const [imPlatform, setImPlatform] = useState<ImBotPlatform>("telegram");
  const [imName, setImName] = useState("");
  const [botToken, setBotToken] = useState("");
  const [appId, setAppId] = useState("");
  const [appToken, setAppToken] = useState("");
  const [allowedSenders, setAllowedSenders] = useState("");
  const [defaultTargetId, setDefaultTargetId] = useState("");
  const [defaultRepoId, setDefaultRepoId] = useState("__all__");
  const [pushNeedsYou, setPushNeedsYou] = useState(true);
  const [pushDelivered, setPushDelivered] = useState(true);
  const [pushBlocked, setPushBlocked] = useState(true);
  const [attachScreenshot, setAttachScreenshot] = useState(true);
  const [imBusy, setImBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [pRes, imRes] = await Promise.all([api.getPocketStatus(), api.listImChannels()]);
      setPocket(pRes);
      setCustomUrl(pRes.network.customPublicUrl ?? "");
      setChannels(imRes.channels);
      setStatuses(imRes.statuses);
      setAuditLogs(imRes.auditLogs);
    } catch {
      // Non-fatal on initial load
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handlePatchNetwork = async (patch: {
    enabled?: boolean;
    preferTailscale?: boolean;
    customPublicUrl?: string;
  }) => {
    setPocketBusy(true);
    setNotice(null);
    try {
      await api.updatePocketNetwork(patch);
      await loadAll();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setPocketBusy(false);
    }
  };

  const handleGenerateQr = async (baseUrl?: string) => {
    setPocketBusy(true);
    setNotice(null);
    try {
      const ch = await api.createPocketPairChallenge(baseUrl || selectedEndpointUrl || undefined);
      setChallenge(ch);
      if (!selectedEndpointUrl && ch.candidateUrls[0]) {
        setSelectedEndpointUrl(ch.candidateUrls[0].baseUrl);
      }
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setPocketBusy(false);
    }
  };

  const handleReloadDaemon = async () => {
    setPocketBusy(true);
    try {
      await api.triggerSelfReload({ skipCanary: true, force: true });
      window.setTimeout(() => void loadAll(), 2000);
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setPocketBusy(false);
    }
  };

  const handleRevokeDevice = async (id: string) => {
    setPocketBusy(true);
    try {
      await api.revokePocketDevice(id);
      await loadAll();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setPocketBusy(false);
    }
  };

  const handleSaveIm = async () => {
    if (!allowedSenders.trim()) return;
    setImBusy(true);
    setNotice(null);
    try {
      await api.upsertImChannel({
        platform: imPlatform,
        name: imName.trim() || `${imPlatform.toUpperCase()} Bot`,
        transport: imPlatform === "telegram" ? "long_poll" : "websocket",
        botToken: botToken.trim() || undefined,
        appId: appId.trim() || undefined,
        appToken: appToken.trim() || undefined,
        allowedSenderIds: allowedSenders,
        defaultTargetId: defaultTargetId.trim() || undefined,
        defaultRepoId,
        pushOnNeedsYou: pushNeedsYou,
        pushOnDelivered: pushDelivered,
        pushOnBlocked: pushBlocked,
        attachPreviewScreenshot: attachScreenshot,
      });
      setAddingIm(false);
      setImName("");
      setBotToken("");
      setAppId("");
      setAppToken("");
      setAllowedSenders("");
      setDefaultTargetId("");
      await loadAll();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setImBusy(false);
    }
  };

  const handleTestIm = async (id: string) => {
    setImBusy(true);
    setNotice(null);
    try {
      const res = await api.testImChannel(id);
      setNotice({
        text: res.ok ? `Sent (${res.messageId ?? "ok"})` : (res.error ?? "Failed"),
        error: !res.ok,
      });
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setImBusy(false);
    }
  };

  const handleDeleteIm = async (id: string) => {
    setImBusy(true);
    try {
      await api.deleteImChannel(id);
      await loadAll();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setImBusy(false);
    }
  };

  const statusByChannel = new Map(statuses.map((s) => [s.channelId, s]));

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-5 text-xs">
      <div>
        <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
          <Smartphone className="w-4 h-4 text-indigo-400" />
          {t("pocket.sectionTitle")}
        </h3>
      </div>

      {notice && (
        <div
          className={`rounded-lg border px-3 py-2 text-[11px] ${
            notice.error
              ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Part A: Pocket Command Center & QR Pairing */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3.5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
              <Wifi className="w-3.5 h-3.5 text-emerald-400" />
              {t("pocket.networkTitle")}
            </div>
            <p className="text-[11px] text-zinc-500 mt-0.5">{t("pocket.networkHint")}</p>
          </div>
          {pocket && (
            <div className="flex items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-full border border-zinc-700 bg-zinc-900 font-mono text-[10px] text-zinc-300">
                {pocket.listeningHost}:{pocket.listeningPort}
                {pocket.httpsPort ? ` · HTTPS :${pocket.httpsPort}` : ""}
              </span>
              {pocket.caCertAvailable && (
                <a
                  href="/api/pocket/ca.crt"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 text-[10px] font-medium"
                >
                  <Download className="w-3 h-3" />
                  CA.crt
                </a>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <SwitchToggle
            checked={Boolean(pocket?.network.enabled)}
            disabled={pocketBusy}
            onChange={(enabled) => void handlePatchNetwork({ enabled })}
            label={t("pocket.enableLanToggle")}
          />
          <SwitchToggle
            checked={pocket?.network.preferTailscale ?? true}
            disabled={pocketBusy}
            onChange={(preferTailscale) => void handlePatchNetwork({ preferTailscale })}
            label={t("pocket.preferTailscaleToggle")}
          />
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="flex-1 min-w-[220px]">
            <label className="block text-zinc-400 mb-1">{t("pocket.customUrlLabel")}</label>
            <input
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="https://sw.your-tailnet.ts.net"
              className={`${INPUT_CLS} font-mono`}
            />
          </div>
          <button
            type="button"
            disabled={pocketBusy}
            onClick={() => void handlePatchNetwork({ customPublicUrl: customUrl })}
            className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200"
          >
            {t("modal.repoSettings.save")}
          </button>
          <button
            type="button"
            disabled={pocketBusy}
            onClick={() => void handleGenerateQr()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 transition"
          >
            {pocketBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <QrCode className="w-3.5 h-3.5" />
            )}
            {t("pocket.generateQrBtn")}
          </button>
        </div>

        {pocket?.needsDaemonReload && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            <span>{t("pocket.reloadWarn")}</span>
            <button
              type="button"
              disabled={pocketBusy}
              onClick={() => void handleReloadDaemon()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium"
            >
              <RefreshCw className="w-3 h-3" />
              {t("pocket.reloadNowBtn")}
            </button>
          </div>
        )}

        {challenge && (
          <div className="grid grid-cols-1 sm:grid-cols-[152px_1fr] gap-4 items-center rounded-xl border border-indigo-500/35 bg-indigo-500/5 p-3.5">
            <div
              className="w-36 h-36 mx-auto bg-white p-2 rounded-lg shadow"
              dangerouslySetInnerHTML={{ __html: challenge.qrSvg }}
            />
            <div className="space-y-2 min-w-0">
              <div>
                <div className="text-[11px] text-zinc-400">{t("pocket.pinLabel")}</div>
                <div className="text-2xl font-mono font-bold tracking-widest text-indigo-200">
                  {challenge.shortPin}
                </div>
              </div>
              {challenge.candidateUrls.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {challenge.candidateUrls.map((cand) => (
                    <button
                      key={cand.baseUrl}
                      type="button"
                      onClick={() => {
                        setSelectedEndpointUrl(cand.baseUrl);
                        void handleGenerateQr(cand.baseUrl);
                      }}
                      className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
                        challenge.pairUrl.startsWith(cand.baseUrl)
                          ? "border-indigo-400 bg-indigo-500/20 text-indigo-100"
                          : "border-zinc-800 bg-zinc-900 text-zinc-400"
                      }`}
                    >
                      {cand.label}
                    </button>
                  ))}
                </div>
              )}
              <div className="font-mono text-[10px] text-zinc-400 break-all">
                {challenge.pairUrl}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-1.5 pt-1">
          <div className="text-[11px] font-semibold text-zinc-300">
            {t("pocket.pairedDevicesTitle")}
          </div>
          {!pocket || pocket.devices.length === 0 ? (
            <p className="text-[11px] text-zinc-500">{t("pocket.noDevices")}</p>
          ) : (
            <div className="space-y-1.5">
              {pocket.devices.map((dev) => (
                <div
                  key={dev.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-zinc-200">{dev.deviceName}</span>
                    <span className="ml-2 font-mono text-[10px] text-zinc-500">
                      {dev.lastIp ?? "paired"} · {new Date(dev.lastSeenAt).toLocaleString()}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={pocketBusy}
                    onClick={() => void handleRevokeDevice(dev.id)}
                    className="px-2 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 text-[11px]"
                  >
                    {t("pocket.revokeBtn")}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Part B: Zero-Public-IP Two-Way IM Channels */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3.5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
              {t("im.title")}
            </div>
            <p className="text-[11px] text-zinc-500 mt-0.5">{t("im.hint")}</p>
          </div>
          <button
            type="button"
            onClick={() => setAddingIm((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 font-medium transition"
          >
            <Plus className="w-3.5 h-3.5" />
            {t("im.addChannelBtn")}
          </button>
        </div>

        {addingIm && (
          <div className="rounded-lg border border-sky-500/30 bg-zinc-900/70 p-3 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-zinc-400 mb-1">{t("im.platformLabel")}</label>
                <select
                  value={imPlatform}
                  onChange={(e) => setImPlatform(e.target.value as ImBotPlatform)}
                  className={INPUT_CLS}
                >
                  <option value="telegram">Telegram Bot (Long-Polling · Zero IP)</option>
                  <option value="feishu">Feishu / Lark App Bot (WebSocket · 免公网)</option>
                  <option value="slack">Slack App (Socket Mode · Zero IP)</option>
                </select>
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">{t("im.nameLabel")}</label>
                <input
                  value={imName}
                  onChange={(e) => setImName(e.target.value)}
                  placeholder="My Mobile Bot"
                  className={INPUT_CLS}
                />
              </div>
            </div>

            {imPlatform === "feishu" ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-zinc-400 mb-1">{t("im.appIdLabel")}</label>
                  <input
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder="cli_a1b2c3d4..."
                    className={`${INPUT_CLS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1">{t("im.appTokenLabel")}</label>
                  <input
                    type="password"
                    value={appToken}
                    onChange={(e) => setAppToken(e.target.value)}
                    className={`${INPUT_CLS} font-mono`}
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-zinc-400 mb-1">{t("im.botTokenLabel")}</label>
                  <input
                    type="password"
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    className={`${INPUT_CLS} font-mono`}
                  />
                </div>
                {imPlatform === "slack" && (
                  <div>
                    <label className="block text-zinc-400 mb-1">{t("im.appTokenLabel")}</label>
                    <input
                      type="password"
                      value={appToken}
                      onChange={(e) => setAppToken(e.target.value)}
                      placeholder="xapp-1-..."
                      className={`${INPUT_CLS} font-mono`}
                    />
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label className="block text-amber-200/90 mb-1">
                  {t("im.allowedSendersLabel")}
                </label>
                <input
                  value={allowedSenders}
                  onChange={(e) => setAllowedSenders(e.target.value)}
                  placeholder="ou_xxx, 123456789, U012ABCDEF"
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">{t("im.defaultTargetLabel")}</label>
                <input
                  value={defaultTargetId}
                  onChange={(e) => setDefaultTargetId(e.target.value)}
                  placeholder="chat_id / open_id"
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3">
                <SwitchToggle
                  checked={pushNeedsYou}
                  onChange={setPushNeedsYou}
                  label={t("im.pushNeedsYou")}
                />
                <SwitchToggle
                  checked={pushDelivered}
                  onChange={setPushDelivered}
                  label={t("im.pushDelivered")}
                />
                <SwitchToggle
                  checked={pushBlocked}
                  onChange={setPushBlocked}
                  label={t("im.pushBlocked")}
                />
                <SwitchToggle
                  checked={attachScreenshot}
                  onChange={setAttachScreenshot}
                  label={t("im.attachScreenshot")}
                />
              </div>
              <select
                value={defaultRepoId}
                onChange={(e) => setDefaultRepoId(e.target.value)}
                className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-200"
              >
                <option value="__all__">{t("projects.all")}</option>
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={imBusy || !allowedSenders.trim()}
                onClick={() => void handleSaveIm()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-medium disabled:opacity-40 transition"
              >
                {imBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {t("im.saveBtn")}
              </button>
            </div>
          </div>
        )}

        {channels.length === 0 ? (
          <p className="text-[11px] text-zinc-500">{t("im.empty")}</p>
        ) : (
          <div className="space-y-2">
            {channels.map((ch) => {
              const st = statusByChannel.get(ch.id);
              return (
                <div
                  key={ch.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          st?.connected ? "bg-emerald-400" : "bg-zinc-600"
                        }`}
                      />
                      <span className="font-semibold text-zinc-100">{ch.name}</span>
                      <span className="px-1.5 py-0.2 rounded bg-zinc-950 border border-zinc-800 font-mono text-[10px] text-sky-300">
                        {ch.platform} · {ch.transport}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-zinc-500">
                      Allowlist: {ch.allowedSenderIds.join(", ")}
                      {st?.lastError ? ` · Error: ${st.lastError}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={imBusy}
                      onClick={() => void handleTestIm(ch.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-200 text-[11px]"
                    >
                      <Send className="w-3 h-3" />
                      {t("im.testBtn")}
                    </button>
                    <button
                      type="button"
                      disabled={imBusy}
                      onClick={() => void handleDeleteIm(ch.id)}
                      className="p-1.5 rounded border border-zinc-800 hover:border-rose-500/40 text-zinc-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {auditLogs.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
            <div className="text-[11px] font-semibold text-zinc-400">{t("im.auditTitle")}</div>
            <div className="max-h-36 overflow-y-auto space-y-1">
              {auditLogs.slice(0, 8).map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between gap-2 text-[10px] font-mono px-2 py-1 rounded bg-zinc-900/80"
                >
                  <span className="flex items-center gap-1.5 min-w-0 truncate">
                    {log.allowed ? (
                      <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                    ) : (
                      <ShieldAlert className="w-3 h-3 text-rose-400 shrink-0" />
                    )}
                    <span className="text-zinc-300">
                      [{log.platform}] {log.senderId} → {log.routedAction}
                    </span>
                    <span className="text-zinc-500 truncate">{log.textExcerpt}</span>
                  </span>
                  <span className="text-zinc-600 shrink-0">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
