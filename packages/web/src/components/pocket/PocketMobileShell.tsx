import { useEffect, useState } from "react";
import {
  Activity,
  Bell,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Send,
  Settings,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";
import { api, getAuthToken, setAuthToken } from "../../api.ts";
import type { MainTab } from "../HeaderBar.tsx";
import { useI18n } from "../../i18n.tsx";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function copyTextHttpSafe(text: string): boolean {
  if (navigator.clipboard && window.isSecureContext) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
    return true;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function isRunningStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

interface PocketPairingGateProps {
  onPaired: () => void;
}

export function PocketPairingGateModal({ onPaired }: PocketPairingGateProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // 1. Auto-exchange `?pairCode=pck_...` when scanning the QR code on mobile!
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pairCode = params.get("pairCode")?.trim();
    if (!pairCode) return;

    setBusy(true);
    setOpen(true);
    api
      .exchangePocketPairCode(pairCode)
      .then((res) => {
        params.delete("pairCode");
        const cleanQuery = params.toString();
        const nextUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ""}${window.location.hash}`;
        window.history.replaceState({}, "", nextUrl);
        setAuthToken(res.deviceToken);
        setOpen(false);
        onPaired();
      })
      .catch((e) => {
        params.delete("pairCode");
        const cleanQuery = params.toString();
        const nextUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ""}${window.location.hash}`;
        window.history.replaceState({}, "", nextUrl);
        setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        setBusy(false);
      });
  }, [onPaired]);

  // 2. Listen for `401 pocketPairRequired` from non-loopback unpaired browsers
  useEffect(() => {
    const handler = () => {
      if (getAuthToken()) return;
      setOpen(true);
    };
    window.addEventListener("super-work:pocket-pair-required", handler);
    return () => window.removeEventListener("super-work:pocket-pair-required", handler);
  }, []);

  if (!open) return null;

  const handleSubmit = async () => {
    if (!pin.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.exchangePocketPairCode(pin.trim(), deviceName.trim() || undefined);
      setAuthToken(res.deviceToken);
      setOpen(false);
      onPaired();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/90 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl border border-indigo-500/40 bg-zinc-900 p-5 shadow-2xl space-y-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center">
            <Smartphone className="w-5 h-5 text-indigo-300" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-zinc-100">{t("pocket.gateTitle")}</h2>
          </div>
        </div>
        <p className="text-xs text-zinc-400 leading-relaxed">{t("pocket.gateHint")}</p>

        <div className="space-y-2.5">
          <input
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            inputMode="numeric"
            placeholder={t("pocket.gatePinPlaceholder")}
            className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-center font-mono text-lg tracking-widest text-zinc-100 placeholder:text-xs placeholder:tracking-normal placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
          />
          <input
            value={deviceName}
            onChange={(e) => setDeviceName(e.target.value)}
            placeholder={t("pocket.gateDevicePlaceholder")}
            className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
          />
        </div>

        {err && <p className="text-xs text-rose-400">{err}</p>}

        <button
          type="button"
          disabled={busy || !pin.trim()}
          onClick={() => void handleSubmit()}
          className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold disabled:opacity-40 transition"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          {t("pocket.gateSubmitBtn")}
        </button>
      </div>
    </div>
  );
}

/**
 * Mobile-only (`md:hidden`) PWA install helper:
 * - On HTTPS / Secure Context when `beforeinstallprompt` fires -> 1-tap native PWA install button.
 * - On non-loopback plain HTTP (where Android Chrome disables "Install App") -> 1-tap Root CA `.crt`
 *   download + session-carrying HTTPS handoff (`https://<host>:<httpsPort>/?token=...`) + `chrome://flags` copy.
 */
export function PocketPwaInstallBanner() {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem("sw_pocket_pwa_dismissed") === "1";
    } catch {
      return false;
    }
  });
  const [standalone] = useState(() => isRunningStandalonePwa());
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [hasToken, setHasToken] = useState(() => Boolean(getAuthToken()));
  const [httpsPort, setHttpsPort] = useState<number | undefined>(undefined);
  const [caAvailable, setCaAvailable] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);
    const onAuth = () => setHasToken(Boolean(getAuthToken()));
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    window.addEventListener("super-work:auth-changed", onAuth);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
      window.removeEventListener("super-work:auth-changed", onAuth);
    };
  }, []);

  const isLoopback =
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  const isPlainLanHttp =
    typeof window !== "undefined" && !window.isSecureContext && !isLoopback;

  useEffect(() => {
    if (!isPlainLanHttp || !hasToken || dismissed || standalone) return;
    api
      .getPocketStatus()
      .then((st) => {
        setHttpsPort(st.httpsPort);
        setCaAvailable(Boolean(st.caCertAvailable));
      })
      .catch(() => undefined);
  }, [isPlainLanHttp, hasToken, dismissed, standalone]);

  if (standalone || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem("sw_pocket_pwa_dismissed", "1");
    } catch {
      // Ignore
    }
  };

  if (installPrompt) {
    return (
      <div className="md:hidden mx-3 mt-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0 text-emerald-200 font-medium">
          <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" />
          <span className="truncate">{t("pocket.pwaReadyTitle")}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={async () => {
              await installPrompt.prompt();
              const choice = await installPrompt.userChoice.catch(() => ({ outcome: "dismissed" }));
              if (choice.outcome === "accepted") setInstallPrompt(null);
            }}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px]"
          >
            {t("pocket.pwaReadyBtn")}
          </button>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={dismiss}
            className="p-1 text-zinc-400 hover:text-zinc-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  if (!isPlainLanHttp || !hasToken) return null;

  const token = getAuthToken();
  const httpsTargetUrl = httpsPort
    ? `https://${window.location.hostname}:${httpsPort}/${token ? `?token=${encodeURIComponent(token)}` : ""}`
    : undefined;

  return (
    <div className="md:hidden mx-3 mt-2 rounded-xl border border-indigo-500/35 bg-indigo-500/10 p-3 space-y-2 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="font-semibold text-indigo-200 flex items-center gap-1.5">
            <Smartphone className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
            {t("pocket.pwaHttpTitle")}
          </div>
          <p className="text-[11px] text-zinc-400 leading-relaxed">{t("pocket.pwaHttpDesc")}</p>
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismiss}
          className="p-1 text-zinc-400 hover:text-zinc-200 shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {caAvailable && (
          <a
            href="/api/pocket/ca.crt"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-400/40 bg-zinc-900/90 text-indigo-200 text-[11px] font-medium"
          >
            <Download className="w-3 h-3" />
            {t("pocket.downloadCaBtn")}
          </a>
        )}
        {httpsTargetUrl && (
          <a
            href={httpsTargetUrl}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold"
          >
            <ExternalLink className="w-3 h-3" />
            {t("pocket.openHttpsBtn")}
          </a>
        )}
        <button
          type="button"
          onClick={() => {
            copyTextHttpSafe(window.location.origin);
            setCopiedNotice(true);
            window.setTimeout(() => setCopiedNotice(false), 3500);
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-300 text-[11px]"
        >
          <Copy className="w-3 h-3" />
          {t("pocket.copyFlagOriginBtn")}
        </button>
      </div>

      {copiedNotice && (
        <p className="text-[11px] text-emerald-300 font-mono break-all">{t("pocket.copiedToast")}</p>
      )}
    </div>
  );
}

export type PocketMobileAnchor = "needs_you" | "live" | "dispatch";

interface PocketBottomTabBarProps {
  activeTab: MainTab;
  activeAnchor?: PocketMobileAnchor;
  pendingInboxCount: number;
  workingCount: number;
  onSelectTab: (tab: MainTab, focusAnchor?: PocketMobileAnchor) => void;
}

/**
 * Thumb-zone fixed bottom navigation bar on mobile screens (`< 768px` / `md:hidden`),
 * respecting iOS & Android PWA `safe-area-inset-bottom`.
 */
export function PocketBottomTabBar({
  activeTab,
  activeAnchor = "dispatch",
  pendingInboxCount,
  workingCount,
  onSelectTab,
}: PocketBottomTabBarProps) {
  const { t } = useI18n();

  return (
    <nav
      aria-label="Pocket Bottom Navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-zinc-800/90 bg-zinc-950/95 backdrop-blur-lg pb-[env(safe-area-inset-bottom)]"
    >
      <div className="grid grid-cols-5 h-14 text-[10px] font-medium">
        <button
          type="button"
          onClick={() => onSelectTab("home", "needs_you")}
          className={`relative flex flex-col items-center justify-center gap-0.5 ${
            activeTab === "home" && activeAnchor === "needs_you"
              ? "text-amber-300"
              : pendingInboxCount > 0
                ? "text-amber-200/80"
                : "text-zinc-400"
          }`}
        >
          <Bell className="w-4 h-4" />
          <span>{t("pocket.navNeedsYou")}</span>
          {pendingInboxCount > 0 && (
            <span className="absolute top-1.5 right-3 px-1.5 rounded-full bg-amber-500 text-zinc-950 font-mono text-[9px] font-bold">
              {pendingInboxCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectTab("home", "live")}
          className={`relative flex flex-col items-center justify-center gap-0.5 ${
            activeTab === "home" && activeAnchor === "live" ? "text-indigo-300" : "text-zinc-400"
          }`}
        >
          <Activity className="w-4 h-4" />
          <span>{t("pocket.navLive")}</span>
          {workingCount > 0 && (
            <span className="absolute top-1.5 right-3 px-1.5 rounded-full bg-indigo-500 text-white font-mono text-[9px] font-bold">
              {workingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectTab("home", "dispatch")}
          className={`flex flex-col items-center justify-center gap-0.5 ${
            activeTab === "home" && activeAnchor === "dispatch" ? "text-indigo-200" : "text-zinc-400"
          }`}
        >
          <div
            className={`w-7 h-7 rounded-full text-white flex items-center justify-center shadow ${
              activeTab === "home" && activeAnchor === "dispatch"
                ? "bg-indigo-600"
                : "bg-indigo-600/70"
            }`}
          >
            <Send className="w-3.5 h-3.5" />
          </div>
          <span>{t("pocket.navDispatch")}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelectTab("history")}
          className={`flex flex-col items-center justify-center gap-0.5 ${
            activeTab === "history" ? "text-indigo-300" : "text-zinc-400"
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>{t("pocket.navHistory")}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelectTab("settings")}
          className={`flex flex-col items-center justify-center gap-0.5 ${
            activeTab === "settings" ? "text-indigo-300" : "text-zinc-400"
          }`}
        >
          <Settings className="w-4 h-4" />
          <span>{t("pocket.navSettings")}</span>
        </button>
      </div>
    </nav>
  );
}
