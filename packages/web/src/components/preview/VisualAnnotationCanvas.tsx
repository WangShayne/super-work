import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, RotateCcw, Send, Trash2 } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";

export interface RedBoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface VisualAnnotationCanvasProps {
  ticketId: string;
  routePath: string;
  defaultBackgroundUrl?: string;
  onSubmittedRework: () => void;
}

const CANVAS_W = 800;
const CANVAS_H = 480;

export function VisualAnnotationCanvas({
  ticketId,
  routePath,
  defaultBackgroundUrl,
  onSubmittedRework,
}: VisualAnnotationCanvasProps) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [bgImg, setBgImg] = useState<HTMLImageElement | null>(null);
  const [boxes, setBoxes] = useState<RedBoxRect[]>([]);
  const [draftBox, setDraftBox] = useState<RedBoxRect | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!defaultBackgroundUrl) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => setBgImg(img);
    img.src = defaultBackgroundUrl;
  }, [defaultBackgroundUrl]);

  useEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    if (bgImg) {
      ctx.fillStyle = "#09090b";
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      const scale = Math.min(CANVAS_W / bgImg.width, CANVAS_H / bgImg.height);
      const dw = bgImg.width * scale;
      const dh = bgImg.height * scale;
      ctx.drawImage(bgImg, (CANVAS_W - dw) / 2, (CANVAS_H - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = "#09090b";
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.strokeStyle = "#27272a";
      ctx.lineWidth = 1;
      for (let x = 0; x < CANVAS_W; x += 40) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, CANVAS_H);
        ctx.stroke();
      }
      for (let y = 0; y < CANVAS_H; y += 40) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(CANVAS_W, y);
        ctx.stroke();
      }
      ctx.fillStyle = "#71717a";
      ctx.font = "13px system-ui, sans-serif";
      ctx.fillText(`Route: ${routePath || "/"} — Drag to draw red boxes or paste (⌘V) screenshot`, 24, 34);
    }

    const drawRect = (b: RedBoxRect, indexLabel?: string, dashed = false) => {
      const rx = b.x * CANVAS_W;
      const ry = b.y * CANVAS_H;
      const rw = b.width * CANVAS_W;
      const rh = b.height * CANVAS_H;
      ctx.save();
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = 3;
      if (dashed) ctx.setLineDash([6, 4]);
      ctx.fillStyle = "rgba(244, 63, 94, 0.12)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      if (indexLabel) {
        ctx.setLineDash([]);
        ctx.fillStyle = "#f43f5e";
        ctx.fillRect(rx, Math.max(0, ry - 20), 28, 20);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 12px monospace";
        ctx.fillText(indexLabel, rx + 5, Math.max(14, ry - 6));
      }
      ctx.restore();
    };

    boxes.forEach((b, idx) => drawRect(b, `#${idx + 1}`));
    if (draftBox) drawRect(draftBox, undefined, true);
  }, [bgImg, boxes, draftBox, routePath]);

  const toNormalizedCoords = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const loadFileIntoBg = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      const img = new Image();
      img.onload = () => setBgImg(img);
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async () => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    if (boxes.length === 0 && !note.trim()) return;
    setSubmitting(true);
    setErr(null);
    try {
      const dataUrl = cvs.toDataURL("image/png");
      await api.submitVisualRework(ticketId, {
        annotatedImageBase64: dataUrl,
        instruction: note.trim() || "Adjust the UI region(s) highlighted with red boxes.",
        routePath,
        boxes,
      });
      setBoxes([]);
      setNote("");
      onSubmittedRework();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onPaste={(e) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of items) {
          if (item.type.startsWith("image/")) {
            const f = item.getAsFile();
            if (f) {
              e.preventDefault();
              loadFileIntoBg(f);
              break;
            }
          }
        }
      }}
      className="rounded-lg border border-rose-500/30 bg-zinc-950/90 p-3 space-y-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold text-rose-200">{t("preview.annotateTitle")}</div>
          <p className="text-[11px] text-zinc-400">{t("preview.annotateHint")}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) loadFileIntoBg(f);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-300"
          >
            <ImagePlus className="w-3 h-3" />
            {t("preview.annotateUploadBg")}
          </button>
          <button
            type="button"
            disabled={boxes.length === 0}
            onClick={() => setBoxes((prev) => prev.slice(0, -1))}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-300 disabled:opacity-40"
          >
            <RotateCcw className="w-3 h-3" />
            {t("preview.annotateUndo")}
          </button>
          <button
            type="button"
            disabled={boxes.length === 0}
            onClick={() => setBoxes([])}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-300 disabled:opacity-40"
          >
            <Trash2 className="w-3 h-3" />
            {t("preview.annotateClear")}
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
        <canvas
          ref={canvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId);
            dragStartRef.current = toNormalizedCoords(e);
            setDraftBox(null);
          }}
          onPointerMove={(e) => {
            if (!dragStartRef.current) return;
            const cur = toNormalizedCoords(e);
            const s = dragStartRef.current;
            setDraftBox({
              x: Math.min(s.x, cur.x),
              y: Math.min(s.y, cur.y),
              width: Math.abs(cur.x - s.x),
              height: Math.abs(cur.y - s.y),
            });
          }}
          onPointerUp={(e) => {
            e.currentTarget.releasePointerCapture?.(e.pointerId);
            if (draftBox && draftBox.width > 0.015 && draftBox.height > 0.015) {
              setBoxes((prev) => [...prev, draftBox]);
            }
            dragStartRef.current = null;
            setDraftBox(null);
          }}
          onPointerCancel={() => {
            dragStartRef.current = null;
            setDraftBox(null);
          }}
          style={{ touchAction: "none" }}
          className="w-full h-auto cursor-crosshair block select-none touch-none"
        />
      </div>

      {err && <div className="text-rose-400 text-[11px]">{err}</div>}

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t("preview.annotateNotePlaceholder")}
          className="flex-1 min-w-[200px] bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-rose-500"
        />
        <button
          type="button"
          disabled={submitting || (boxes.length === 0 && !note.trim())}
          onClick={() => void handleSubmit()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-40 transition"
        >
          {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          {submitting ? t("preview.annotateSubmitting") : t("preview.annotateSubmit")}
        </button>
      </div>
    </div>
  );
}
