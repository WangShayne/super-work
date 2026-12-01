import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  AtSign,
  ExternalLink,
  FileCode2,
  Folder,
  ImagePlus,
  Link2,
  Loader2,
  X,
} from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type {
  ContextImageAttachment,
  RepoFileMatchItem,
  ResolvedExternalLink,
} from "../../types.ts";
import {
  type ActiveAtMentionToken,
  detectActiveAtToken,
  extractTrackableExternalUrls,
  replaceActiveAtToken,
} from "../../utils/richContextHelpers.ts";

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Failed to read image file"));
    reader.readAsDataURL(file);
  });
}

export interface UseRichContextOptions {
  repoId?: string;
  value: string;
  onChange: (next: string) => void;
  inputRef?: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
}

export function useRichContextController({
  repoId,
  value,
  onChange,
  inputRef,
}: UseRichContextOptions) {
  const [attachments, setAttachments] = useState<ContextImageAttachment[]>([]);
  const [resolvedLinks, setResolvedLinks] = useState<ResolvedExternalLink[]>([]);
  const [mentionedPaths, setMentionedPaths] = useState<string[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [resolvingCount, setResolvingCount] = useState(0);
  const [contextError, setContextError] = useState("");
  const [dragActive, setDragActive] = useState(false);

  const [atToken, setAtToken] = useState<ActiveAtMentionToken | null>(null);
  const [fileMatches, setFileMatches] = useState<RepoFileMatchItem[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [linkInputOpen, setLinkInputOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const seenResolvedUrlsRef = useRef<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clearRichContext = useCallback(() => {
    setAttachments([]);
    setResolvedLinks([]);
    setMentionedPaths([]);
    setAtToken(null);
    setFileMatches([]);
    setLinkInputOpen(false);
    setLinkDraft("");
    setContextError("");
    seenResolvedUrlsRef.current.clear();
  }, []);

  const uploadImageFiles = useCallback(async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/")).slice(0, 4);
    if (imageFiles.length === 0) return;
    setContextError("");
    setUploadingCount((c) => c + imageFiles.length);
    try {
      for (const file of imageFiles) {
        const dataBase64 = await fileToDataUrl(file);
        const { attachment } = await api.uploadContextAttachment({
          fileName: file.name || "screenshot.png",
          mimeType: file.type || "image/png",
          dataBase64,
        });
        setAttachments((prev) =>
          prev.some((a) => a.id === attachment.id) ? prev : [...prev, attachment],
        );
      }
    } catch (err) {
      setContextError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingCount((c) => Math.max(0, c - imageFiles.length));
    }
  }, []);

  const resolveUrl = useCallback(async (rawUrl: string) => {
    const clean = rawUrl.trim();
    if (!clean || seenResolvedUrlsRef.current.has(clean)) return;
    seenResolvedUrlsRef.current.add(clean);
    setContextError("");
    setResolvingCount((c) => c + 1);
    try {
      const { link } = await api.resolveContextLink(clean);
      seenResolvedUrlsRef.current.add(link.url);
      setResolvedLinks((prev) =>
        prev.some((l) => l.url === link.url) ? prev : [...prev, link],
      );
    } catch (err) {
      seenResolvedUrlsRef.current.delete(clean);
      setContextError(err instanceof Error ? err.message : String(err));
    } finally {
      setResolvingCount((c) => Math.max(0, c - 1));
    }
  }, []);

  // Track cursor-aware `@<query>` mention token
  const syncCursorMention = useCallback(
    (nextText: string, explicitCursor?: number | null) => {
      if (!repoId) {
        setAtToken(null);
        return;
      }
      const cursor =
        explicitCursor ?? inputRef?.current?.selectionStart ?? nextText.length;
      const detected = detectActiveAtToken(nextText, cursor);
      setAtToken(detected);
      setActiveMatchIdx(0);
    },
    [repoId, inputRef],
  );

  // Debounced repo (or cross-repo) file search when `@` popover is active
  useEffect(() => {
    if (!atToken || !repoId) {
      setFileMatches([]);
      return;
    }
    let cancelled = false;
    const isCrossRepo = repoId === "__all__" || repoId.startsWith("wsg_");
    const timer = window.setTimeout(() => {
      const req = isCrossRepo
        ? api.searchCrossRepoFiles(atToken.query, repoId.startsWith("wsg_") ? repoId : undefined)
        : api.searchRepoFiles(repoId, atToken.query, 12);
      req
        .then(({ files }) => {
          if (!cancelled) {
            setFileMatches(files);
            setActiveMatchIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setFileMatches([]);
        });
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [atToken, repoId]);

  const applyMentionSelection = useCallback(
    (item: RepoFileMatchItem) => {
      if (!atToken) return;
      const { nextText, nextCursor } = replaceActiveAtToken(value, atToken, item.path);
      onChange(nextText);
      const cleanScope = item.path.endsWith("/") ? `${item.path}**` : item.path;
      setMentionedPaths((prev) => (prev.includes(cleanScope) ? prev : [...prev, cleanScope]));
      setAtToken(null);
      setFileMatches([]);
      requestAnimationFrame(() => {
        const el = inputRef?.current;
        if (el) {
          el.focus();
          try {
            el.setSelectionRange(nextCursor, nextCursor);
          } catch {
            // Ignore input types without selection range
          }
        }
      });
    },
    [atToken, value, onChange, inputRef],
  );

  const onPaste = useCallback(
    (e: ClipboardEvent<HTMLElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const imgFiles: File[] = [];
      for (const it of items) {
        if (it.kind === "file" && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) imgFiles.push(f);
        }
      }
      if (imgFiles.length > 0) {
        e.preventDefault();
        void uploadImageFiles(imgFiles);
        return;
      }
      const pastedText = e.clipboardData?.getData("text/plain") ?? "";
      const urls = extractTrackableExternalUrls(pastedText);
      for (const u of urls.slice(0, 3)) {
        void resolveUrl(u);
      }
    },
    [uploadImageFiles, resolveUrl],
  );

  const onDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) {
      e.preventDefault();
      setDragActive(true);
    }
  }, []);

  const onDragLeave = useCallback(() => {
    setDragActive(false);
  }, []);

  const onDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      setDragActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (files.length > 0) {
        e.preventDefault();
        void uploadImageFiles(files);
      }
    },
    [uploadImageFiles],
  );

  const onKeyDownIntercept = useCallback(
    (e: KeyboardEvent<HTMLElement>): boolean => {
      if (!atToken || fileMatches.length === 0) return false;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveMatchIdx((i) => (i + 1) % fileMatches.length);
        return true;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveMatchIdx((i) => (i - 1 + fileMatches.length) % fileMatches.length);
        return true;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.metaKey && !e.ctrlKey) {
        const picked = fileMatches[activeMatchIdx];
        if (picked) {
          e.preventDefault();
          applyMentionSelection(picked);
          return true;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setAtToken(null);
        setFileMatches([]);
        return true;
      }
      return false;
    },
    [atToken, fileMatches, activeMatchIdx, applyMentionSelection],
  );

  const triggerAtMentionButton = useCallback(() => {
    const prefix = value && !/\s$/.test(value) ? `${value} @` : `${value}@`;
    onChange(prefix);
    syncCursorMention(prefix, prefix.length);
    requestAnimationFrame(() => {
      const el = inputRef?.current;
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(prefix.length, prefix.length);
        } catch {
          // Ignore
        }
      }
    });
  }, [value, onChange, syncCursorMention, inputRef]);

  const hasRichItems =
    attachments.length > 0 || resolvedLinks.length > 0 || mentionedPaths.length > 0;

  return {
    attachments,
    resolvedLinks,
    mentionedPaths,
    hasRichItems,
    dragActive,
    syncCursorMention,
    onPaste,
    onDragOver,
    onDragLeave,
    onDrop,
    onKeyDownIntercept,
    clearRichContext,
    stripProps: {
      repoId,
      attachments,
      resolvedLinks,
      mentionedPaths,
      uploadingCount,
      resolvingCount,
      contextError,
      dragActive,
      atToken,
      fileMatches,
      activeMatchIdx,
      linkInputOpen,
      linkDraft,
      fileInputRef,
      setLinkInputOpen,
      setLinkDraft,
      onUploadFiles: uploadImageFiles,
      onTriggerAtMention: triggerAtMentionButton,
      onSelectFileMatch: applyMentionSelection,
      onResolveLinkSubmit: async () => {
        if (!linkDraft.trim()) return;
        const target = linkDraft.trim();
        setLinkDraft("");
        setLinkInputOpen(false);
        await resolveUrl(target);
      },
      onRemoveAttachment: (id: string) =>
        setAttachments((prev) => prev.filter((a) => a.id !== id)),
      onRemoveLink: (url: string) => {
        seenResolvedUrlsRef.current.delete(url);
        setResolvedLinks((prev) => prev.filter((l) => l.url !== url));
      },
      onRemoveMention: (path: string) =>
        setMentionedPaths((prev) => prev.filter((p) => p !== path)),
    },
  };
}

export type RichContextStripProps = ReturnType<typeof useRichContextController>["stripProps"] & {
  compact?: boolean;
};

export function RichContextStrip({
  repoId,
  attachments,
  resolvedLinks,
  mentionedPaths,
  uploadingCount,
  resolvingCount,
  contextError,
  dragActive,
  atToken,
  fileMatches,
  activeMatchIdx,
  linkInputOpen,
  linkDraft,
  fileInputRef,
  compact = false,
  setLinkInputOpen,
  setLinkDraft,
  onUploadFiles,
  onTriggerAtMention,
  onSelectFileMatch,
  onResolveLinkSubmit,
  onRemoveAttachment,
  onRemoveLink,
  onRemoveMention,
}: RichContextStripProps) {
  const { t } = useI18n();
  const canSearchFiles = Boolean(repoId && repoId !== "__all__");
  const btnCls = compact
    ? "inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-800 bg-zinc-950/70 text-[11px] text-zinc-400 hover:text-zinc-200 hover:border-zinc-700 transition"
    : "inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-zinc-800 bg-zinc-950/60 text-[11px] text-zinc-400 hover:text-zinc-200 hover:border-zinc-700 transition";

  return (
    <div className="space-y-2">
      {/* `@` File Autocomplete Popover */}
      {atToken && canSearchFiles && (
        <div
          role="listbox"
          className="rounded-xl border border-indigo-500/40 bg-zinc-950/95 shadow-xl overflow-hidden max-h-52 overflow-y-auto"
        >
          {fileMatches.length === 0 ? (
            <div className="px-3 py-2 text-[11px] text-zinc-500">
              {t("context.noMatchingFiles")}
            </div>
          ) : (
            fileMatches.map((item, idx) => (
              <button
                key={item.path}
                type="button"
                role="option"
                aria-selected={idx === activeMatchIdx}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectFileMatch(item);
                }}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs font-mono transition ${
                  idx === activeMatchIdx
                    ? "bg-indigo-500/20 text-indigo-200"
                    : "text-zinc-300 hover:bg-zinc-900"
                }`}
              >
                {item.kind === "dir" ? (
                  <Folder className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                ) : (
                  <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                )}
                <span className="truncate">{item.path}</span>
              </button>
            ))
          )}
        </div>
      )}

      {/* Drag Hint */}
      {dragActive && (
        <div className="rounded-lg border border-dashed border-indigo-400/60 bg-indigo-500/10 px-3 py-2 text-center text-xs text-indigo-200">
          {t("context.dropHint")}
        </div>
      )}

      {/* Attached Screenshots, @Mentions & External Links */}
      {(attachments.length > 0 ||
        resolvedLinks.length > 0 ||
        mentionedPaths.length > 0 ||
        uploadingCount > 0 ||
        resolvingCount > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {attachments.map((att) => (
            <div
              key={att.id}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/80 pl-1 pr-2 py-1 text-[11px] text-zinc-200"
            >
              <img
                src={api.getContextAttachmentUrl(att.id)}
                alt={att.fileName}
                className="w-6 h-6 rounded object-cover border border-zinc-800 bg-zinc-900"
              />
              <span className="max-w-[140px] truncate font-mono text-[10px]">
                {att.fileName}
              </span>
              <button
                type="button"
                onClick={() => onRemoveAttachment(att.id)}
                aria-label={t("context.removeItem")}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}

          {mentionedPaths.map((p) => (
            <span
              key={p}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-200"
            >
              @{p}
              <button
                type="button"
                onClick={() => onRemoveMention(p)}
                aria-label={t("context.removeItem")}
                className="text-emerald-300/70 hover:text-emerald-100"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          ))}

          {resolvedLinks.map((lnk) => (
            <div
              key={lnk.url}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[11px] text-sky-200 max-w-full"
            >
              <span className="font-mono text-[10px] uppercase px-1 rounded bg-sky-500/20 text-sky-100 shrink-0">
                {lnk.provider === "gitlab" ? "GL" : "GH"} {lnk.kind.toUpperCase()}{" "}
                {lnk.kind === "mr" ? `!${lnk.number}` : `#${lnk.number}`}
              </span>
              <a
                href={lnk.url}
                target="_blank"
                rel="noreferrer"
                className="truncate max-w-[220px] hover:underline inline-flex items-center gap-1"
              >
                <span className="truncate">{lnk.title}</span>
                <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-75" />
              </a>
              <button
                type="button"
                onClick={() => onRemoveLink(lnk.url)}
                aria-label={t("context.removeItem")}
                className="text-sky-300/70 hover:text-sky-100 shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}

          {uploadingCount > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-indigo-300">
              <Loader2 className="w-3 h-3 animate-spin" />
              {t("context.uploading")}
            </span>
          )}
          {resolvingCount > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-sky-300">
              <Loader2 className="w-3 h-3 animate-spin" />
              {t("context.resolvingLink")}
            </span>
          )}
        </div>
      )}

      {/* Optional inline URL input */}
      {linkInputOpen && (
        <div className="flex items-center gap-1.5">
          <input
            type="url"
            value={linkDraft}
            onChange={(e) => setLinkDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void onResolveLinkSubmit();
              } else if (e.key === "Escape") {
                setLinkInputOpen(false);
              }
            }}
            placeholder={t("context.linkPlaceholder")}
            className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
          />
          <button
            type="button"
            disabled={!linkDraft.trim()}
            onClick={() => void onResolveLinkSubmit()}
            className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs disabled:opacity-40 transition"
          >
            {t("context.linkResolveBtn")}
          </button>
          <button
            type="button"
            onClick={() => setLinkInputOpen(false)}
            className="p-1 text-zinc-500 hover:text-zinc-300"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {contextError && <div className="text-[11px] text-rose-400">{contextError}</div>}

      {/* Quick Action Triggers */}
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length > 0) void onUploadFiles(files);
          }}
        />
        <button
          type="button"
          title={t("context.attachImageTitle")}
          onClick={() => fileInputRef.current?.click()}
          className={btnCls}
        >
          <ImagePlus className="w-3 h-3" aria-hidden="true" />
          {t("context.attachImage")}
        </button>
        {canSearchFiles && (
          <button
            type="button"
            title={t("context.mentionFileTitle")}
            onClick={onTriggerAtMention}
            className={btnCls}
          >
            <AtSign className="w-3 h-3" aria-hidden="true" />
            {t("context.mentionFile")}
          </button>
        )}
        <button
          type="button"
          title={t("context.addLinkTitle")}
          onClick={() => setLinkInputOpen(!linkInputOpen)}
          className={btnCls}
        >
          <Link2 className="w-3 h-3" aria-hidden="true" />
          {t("context.addLink")}
        </button>
      </div>
    </div>
  );
}
