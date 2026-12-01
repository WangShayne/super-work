import { useEffect, useState } from "react";
import {
  Activity,
  Bell,
  Clock,
  Loader2,
  Send,
  Settings,
  Smartphone,
} from "lucide-react";
import { api, setAuthToken } from "../../api.ts";
import type { MainTab } from "../HeaderBar.tsx";
import { useI18n } from "../../i18n.tsx";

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
        setAuthToken(res.deviceToken);
        params.delete("pairCode");
        const cleanQuery = params.toString();
        const nextUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ""}${window.location.hash}`;
        window.history.replaceState({}, "", nextUrl);
        setOpen(false);
        onPaired();
      })
      .catch((e) => {
        setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        setBusy(false);
      });
  }, [onPaired]);

  // 2. Listen for `401 pocketPairRequired` from non-loopback unpaired browsers
  useEffect(() => {
    const handler = () => setOpen(true);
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

interface PocketBottomTabBarProps {
  activeTab: MainTab;
  pendingInboxCount: number;
  workingCount: number;
  onSelectTab: (tab: MainTab, focusAnchor?: "needs_you" | "live" | "dispatch") => void;
}

/**
 * Thumb-zone fixed bottom navigation bar on mobile screens (`< 768px` / `md:hidden`),
 * respecting iOS PWA `safe-area-inset-bottom`.
 */
export function PocketBottomTabBar({
  activeTab,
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
            activeTab === "home" && pendingInboxCount > 0 ? "text-amber-300" : "text-zinc-400"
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
          className="relative flex flex-col items-center justify-center gap-0.5 text-zinc-400"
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
          className="flex flex-col items-center justify-center gap-0.5 text-indigo-300"
        >
          <div className="w-7 h-7 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow">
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
