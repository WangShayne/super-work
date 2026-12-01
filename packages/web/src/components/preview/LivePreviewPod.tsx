import { useState } from "react";
import {
  Camera,
  ExternalLink,
  Laptop,
  Loader2,
  PenTool,
  Play,
  RefreshCw,
  Smartphone,
  Square,
  Tablet,
} from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type { PreviewSession, Ticket, TicketVisualDiffReport } from "../../types.ts";
import { VisualAnnotationCanvas } from "./VisualAnnotationCanvas.tsx";

type ViewportMode = "desktop" | "tablet" | "mobile";

const VIEWPORT_PX: Record<ViewportMode, { width: number; height: number; cssWidth: string }> = {
  desktop: { width: 1280, height: 800, cssWidth: "100%" },
  tablet: { width: 768, height: 900, cssWidth: "768px" },
  mobile: { width: 390, height: 740, cssWidth: "390px" },
};

interface LivePreviewPodProps {
  ticket: Ticket;
  activePreview: PreviewSession | undefined;
  onRefresh: () => void;
}

export function LivePreviewPod({ ticket, activePreview, onRefresh }: LivePreviewPodProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [diffBusy, setDiffBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [routePath, setRoutePath] = useState("/");
  const [annotateOpen, setAnnotateOpen] = useState(false);
  const [latestDiff, setLatestDiff] = useState<TicketVisualDiffReport | null>(null);

  const persistedDiff =
    latestDiff ??
    (ticket.inlineMemory.visualDiffReports?.length
      ? ticket.inlineMemory.visualDiffReports[ticket.inlineMemory.visualDiffReports.length - 1]!
      : null);

  const normalizedRoute = routePath.trim().startsWith("/")
    ? routePath.trim()
    : `/${routePath.trim()}`;
  const isRemoteHost =
    typeof window !== "undefined" &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1" &&
    window.location.hostname !== "::1";
  const basePreviewUrl = activePreview
    ? isRemoteHost
      ? (activePreview.proxyPath ?? `/api/previews/${activePreview.id}/proxy/`).replace(/\/+$/, "")
      : activePreview.url
    : "";
  const iframeSrc = activePreview ? `${basePreviewUrl}${normalizedRoute}` : "";

  const handleStart = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.startPreview({ ticketId: ticket.id, ttlMinutes: 15 });
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!activePreview) return;
    setBusy(true);
    setErr(null);
    try {
      await api.stopPreview(activePreview.id);
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRenew = async () => {
    if (!activePreview) return;
    setBusy(true);
    setErr(null);
    try {
      await api.renewPreview(activePreview.id, 15);
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleVisualDiff = async () => {
    setDiffBusy(true);
    setErr(null);
    try {
      const vp = VIEWPORT_PX[viewport];
      const res = await api.runTicketVisualDiff(ticket.id, {
        routePath: normalizedRoute,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
      });
      setLatestDiff(res.report);
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDiffBusy(false);
    }
  };

  const artifactRawUrl = (artId: string) => `/api/artifacts/${encodeURIComponent(artId)}/raw`;

  return (
    <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-3.5 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-sky-200">{t("preview.podTitle")}</span>
          {activePreview?.frameworkHint && (
            <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono text-[10px] text-emerald-300">
              {activePreview.frameworkHint}
            </span>
          )}
          {activePreview?.linkedUpstreamPort && (
            <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/35 font-mono text-[10px] text-violet-200">
              {t("crossRepo.linkedPreviewRunning").replace(
                "{port}",
                String(activePreview.linkedUpstreamPort),
              )}
            </span>
          )}
          {activePreview && (
            <span className="text-[11px] font-mono text-sky-300/90">
              {activePreview.status === "ready"
                ? t("preview.runningPort").replace("{port}", String(activePreview.port))
                : t("preview.podStarting")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!activePreview ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStart()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium disabled:opacity-40 transition"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              {t("preview.openPodBtn")}
            </button>
          ) : (
            <>
              <a
                href={iframeSrc}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-sky-500/40 bg-zinc-950/80 hover:bg-zinc-900 text-sky-200 text-[11px]"
              >
                {t("preview.openNewTab")}
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRenew()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 text-[11px] disabled:opacity-40"
              >
                <RefreshCw className="w-3 h-3" />
                {t("preview.podRenewBtn")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[11px] disabled:opacity-40"
              >
                <Square className="w-3 h-3" />
                {t("preview.stopBtn")}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Viewport & Visual Actions Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-sky-500/15">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
            {(
              [
                ["desktop", Laptop, t("preview.viewportDesktop")],
                ["tablet", Tablet, t("preview.viewportTablet")],
                ["mobile", Smartphone, t("preview.viewportMobile")],
              ] as const
            ).map(([id, Icon, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setViewport(id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] transition ${
                  viewport === id
                    ? "bg-sky-500/20 text-sky-200 font-medium"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon className="w-3 h-3" />
                {label}
              </button>
            ))}
          </div>
          <input
            value={routePath}
            onChange={(e) => setRoutePath(e.target.value)}
            placeholder={t("preview.routePlaceholder")}
            className="w-28 bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 font-mono text-[11px] text-zinc-200 focus:outline-none focus:border-sky-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={diffBusy}
            onClick={() => void handleVisualDiff()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-[11px] font-medium disabled:opacity-40 transition"
          >
            {diffBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
            {diffBusy ? t("preview.visualDiffRunning") : t("preview.visualDiffBtn")}
          </button>
          <button
            type="button"
            onClick={() => setAnnotateOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition ${
              annotateOpen
                ? "border-rose-500/60 bg-rose-500/25 text-rose-100"
                : "border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200"
            }`}
          >
            <PenTool className="w-3 h-3" />
            {t("preview.annotateBtn")}
          </button>
        </div>
      </div>

      {err && <div className="text-rose-400 text-[11px] break-words">{err}</div>}

      {/* Embedded Responsive Preview Iframe */}
      {activePreview && activePreview.status === "ready" && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-2 overflow-x-auto flex justify-center">
          <iframe
            title={`Live Preview ${ticket.id}`}
            src={iframeSrc}
            style={{ width: VIEWPORT_PX[viewport].cssWidth, height: 420 }}
            className="rounded border border-zinc-800 bg-white transition-all"
          />
        </div>
      )}

      {/* Before / After / Pixel Diff Comparison Strip */}
      {persistedDiff && (
        <div className="rounded-lg border border-indigo-500/30 bg-zinc-950/80 p-3 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-indigo-200">
              {persistedDiff.routePath} · {persistedDiff.viewport.width}×{persistedDiff.viewport.height}
            </span>
            <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 font-mono text-rose-200">
              {(persistedDiff.diffRatio * 100).toFixed(2)}% ({persistedDiff.changedPixels} px)
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {[
              [t("preview.visualBefore"), persistedDiff.beforeArtifactId],
              [t("preview.visualAfter"), persistedDiff.afterArtifactId],
              [t("preview.visualDelta"), persistedDiff.diffArtifactId],
            ].map(([label, artId]) => (
              <a
                key={artId}
                href={artifactRawUrl(artId!)}
                target="_blank"
                rel="noreferrer"
                className="block rounded-lg border border-zinc-800 bg-zinc-900/60 p-1.5 space-y-1 hover:border-indigo-500/50 transition"
              >
                <div className="text-[10px] text-zinc-400 truncate">{label}</div>
                <img
                  src={artifactRawUrl(artId!)}
                  alt={label}
                  className="w-full h-28 object-cover object-top rounded border border-zinc-800 bg-zinc-950"
                />
              </a>
            ))}
          </div>
        </div>
      )}

      {/* Built-in Red-Box Annotation Rework Studio */}
      {annotateOpen && (
        <VisualAnnotationCanvas
          ticketId={ticket.id}
          routePath={normalizedRoute}
          defaultBackgroundUrl={
            persistedDiff ? artifactRawUrl(persistedDiff.afterArtifactId) : undefined
          }
          onSubmittedRework={() => {
            setAnnotateOpen(false);
            onRefresh();
          }}
        />
      )}
    </div>
  );
}
