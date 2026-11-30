import { useRef, type ReactNode } from "react";
import { ChevronDown, Clock, Compass, Database, FileDiff, History, Send, Terminal } from "lucide-react";
import { useI18n } from "../../i18n.tsx";
import type {
  ContextImageAttachment,
  PublicModelProfile,
  ResolvedExternalLink,
} from "../../types.ts";
import { RichContextStrip, useRichContextController } from "../context/RichContextStrip.tsx";

export type DrawerTab = "overview" | "changes" | "recall" | "outbox" | "checkpoints";

const SECONDARY_TABS: DrawerTab[] = ["recall", "outbox", "checkpoints"];

interface DrawerTabBarProps {
  tab: DrawerTab;
  setTab: (tab: DrawerTab) => void;
  moreOpen: boolean;
  setMoreOpen: (updater: (prev: boolean) => boolean) => void;
  checkpointCount: number;
  outboxCount: number;
  /** Low-frequency actions (Save Golden Eval, Reclaim Worktree, preview, …) shown in the More bar. */
  moreActions?: ReactNode;
}

/** 2 primary tabs (Overview / Changes) plus a quiet `More` secondary bar (tabs + low-frequency actions). */
export function DrawerTabBar({
  tab,
  setTab,
  moreOpen,
  setMoreOpen,
  checkpointCount,
  outboxCount,
  moreActions,
}: DrawerTabBarProps) {
  const { t } = useI18n();
  const primary = [
    { id: "overview" as const, label: t("drawer.tab.overview"), icon: Terminal },
    { id: "changes" as const, label: t("drawer.tab.changes"), icon: FileDiff },
  ];
  const secondary = [
    { id: "checkpoints" as const, label: `${t("drawer.tab.checkpoints")} (${checkpointCount})`, icon: Clock },
    { id: "recall" as const, label: t("drawer.tab.recall"), icon: History },
    { id: "outbox" as const, label: `${t("drawer.tab.outbox")} (${outboxCount})`, icon: Database },
  ];
  return (
    <>
      <div className="px-5 border-b border-zinc-800 flex items-center gap-1 bg-zinc-950" role="tablist">
        {primary.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition ${
              tab === id
                ? "border-indigo-500 text-indigo-300"
                : "border-transparent text-zinc-500 hover:text-zinc-300"
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
          className={`ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] rounded-md transition ${
            moreOpen || SECONDARY_TABS.includes(tab)
              ? "text-indigo-300 bg-zinc-900"
              : "text-zinc-500 hover:text-zinc-300"
          }`}
        >
          {t("drawer.more")}
          <ChevronDown className={`w-3 h-3 transition-transform ${moreOpen ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
      </div>
      {moreOpen && (
        <div className="px-5 py-2 border-b border-zinc-800 bg-zinc-900/40 flex flex-wrap items-center gap-2">
          {secondary.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] border transition ${
                tab === id
                  ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200"
                  : "border-zinc-800 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon className="w-3 h-3" aria-hidden="true" />
              {label}
            </button>
          ))}
          {moreActions && (
            <div
              role="group"
              aria-label={t("drawer.moreActions")}
              className="basis-full flex flex-wrap items-center gap-2 pt-2 mt-1 border-t border-zinc-800/70 empty:hidden"
            >
              {moreActions}
            </div>
          )}
        </div>
      )}
    </>
  );
}

export interface SteerRichPayload {
  attachments?: ContextImageAttachment[];
  resolvedLinks?: ResolvedExternalLink[];
  mentionedPaths?: string[];
}

interface SteerBarProps {
  /** true → live steer of the running worker; false → thread follow-up message. */
  steerable: boolean;
  repoId?: string;
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  /** "" keep current model · "auto" auto-pick · otherwise a ready ModelProfile id. */
  model: string;
  onModelChange: (model: string) => void;
  modelProfiles: PublicModelProfile[];
  onSubmit: (e: React.FormEvent, rich?: SteerRichPayload) => Promise<void> | void;
}

/** Permanent footer input of the DeepDive drawer (supports screenshots, @file mentions & external links). */
export function SteerBar({
  steerable,
  repoId,
  value,
  onChange,
  busy,
  model,
  onModelChange,
  modelProfiles,
  onSubmit,
}: SteerBarProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const richCtx = useRichContextController({
    repoId,
    value,
    onChange,
    inputRef,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim() && richCtx.attachments.length === 0) return;
    await onSubmit(e, {
      attachments: richCtx.attachments.length > 0 ? richCtx.attachments : undefined,
      resolvedLinks: richCtx.resolvedLinks.length > 0 ? richCtx.resolvedLinks : undefined,
      mentionedPaths: richCtx.mentionedPaths.length > 0 ? richCtx.mentionedPaths : undefined,
    });
    richCtx.clearRichContext();
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      onDragOver={richCtx.onDragOver}
      onDragLeave={richCtx.onDragLeave}
      onDrop={richCtx.onDrop}
      className="px-5 py-3 border-t border-zinc-800 bg-zinc-900/60 space-y-2"
    >
      <RichContextStrip {...richCtx.stripProps} compact />
      <div className="flex items-center gap-2">
        {steerable && <Compass className="w-3.5 h-3.5 text-sky-400 shrink-0" aria-hidden />}
        <input
          ref={inputRef}
          type="text"
          value={value}
          onPaste={richCtx.onPaste}
          onChange={(e) => {
            onChange(e.target.value);
            richCtx.syncCursorMention(e.target.value, e.target.selectionStart);
          }}
          onClick={(e) => richCtx.syncCursorMention(value, e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            richCtx.onKeyDownIntercept(e);
          }}
          placeholder={steerable ? t("drawer.liveSteerPlaceholder") : t("drawer.threadPlaceholder")}
          aria-label={t("drawer.steerBarLabel")}
          className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
        />
        {steerable && (
          <select
            value={model}
            onChange={(e) => onModelChange(e.target.value)}
            aria-label={t("composer.engine")}
            className="bg-zinc-950 border border-zinc-800 rounded-md px-2 py-2 text-[11px] text-zinc-300 max-w-[9rem] sm:max-w-[14rem] truncate"
          >
            <option value="">{t("models.picker.keep")}</option>
            <option value="auto">{t("models.picker.autoPick")}</option>
            {modelProfiles
              .filter((p) => p.ready)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        )}
        <button
          type="submit"
          disabled={busy || (!value.trim() && richCtx.attachments.length === 0)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-40 transition"
        >
          <Send className="w-3.5 h-3.5" />
          {steerable ? t("drawer.liveSteerBtn") : t("drawer.injectButton")}
        </button>
      </div>
    </form>
  );
}
