import { useState } from "react";
import { FolderOpen, FolderTree, Loader2 } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import { FolderBrowserPanel } from "./FolderBrowserPanel.tsx";

export const REPO_FIELD =
  "w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-zinc-100 focus:outline-none focus:border-indigo-500";

interface PathPickerFieldProps {
  value: string;
  onChange: (path: string) => void;
  /** Called when a folder was chosen via the native dialog or embedded browser. */
  onPicked?: (path: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  extraAction?: React.ReactNode;
}

/** Path input with a native "Select folder…" button and an embedded folder browser toggle. */
export function PathPickerField({
  value,
  onChange,
  onPicked,
  onBlur,
  placeholder,
  extraAction,
}: PathPickerFieldProps) {
  const { t } = useI18n();
  const [browsing, setBrowsing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState("");

  const choose = (path: string) => {
    onChange(path);
    onPicked?.(path);
  };

  const pickNative = async () => {
    setPicking(true);
    setNotice("");
    try {
      const res = await api.pickDirectory();
      if (res.path) {
        choose(res.path);
        setBrowsing(false);
      } else if (res.unsupported) {
        setNotice(t("modal.repo.pickUnsupported"));
        setBrowsing(true);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
      setBrowsing(true);
    } finally {
      setPicking(false);
    }
  };

  const BTN =
    "shrink-0 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 disabled:opacity-40";
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
          className={`${REPO_FIELD} font-mono`}
        />
        <button type="button" disabled={picking} onClick={() => void pickNative()} className={BTN}>
          {picking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOpen className="w-3.5 h-3.5" />}
          {t("modal.repo.pickFolder")}
        </button>
        <button type="button" onClick={() => setBrowsing((v) => !v)} aria-pressed={browsing} className={BTN}>
          <FolderTree className="w-3.5 h-3.5" />
          {t("modal.repo.browseDir")}
        </button>
        {extraAction}
      </div>
      {notice && <div className="text-amber-300 break-words">{notice}</div>}
      {browsing && (
        <FolderBrowserPanel
          initialPath={value}
          onSelect={(p) => {
            choose(p);
            setBrowsing(false);
          }}
        />
      )}
    </div>
  );
}
