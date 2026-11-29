import type {
  ApiModelProtocol,
  CliEngineId,
  ModelProfileKind,
  ModelProfilePatch,
  PublicModelProfile,
  ReasoningEffort,
} from "../../types.ts";
import type { TranslationKey } from "../../i18n.tsx";

/** Peer templates offered by "+ Add Model" (4 API protocols + 11 mainstream CLIs + Custom CLI). */
export interface ModelTemplate {
  id: string;
  titleKey: TranslationKey;
  kind: ModelProfileKind;
  cliEngine?: CliEngineId;
  apiProtocol?: ApiModelProtocol;
  name: string;
  baseUrl: string;
  model: string;
  suggestions: string[];
}

export const MODEL_TEMPLATES: ModelTemplate[] = [
  { id: "deepseek", titleKey: "models.tpl.deepseek", kind: "api", apiProtocol: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", suggestions: ["deepseek-chat", "deepseek-reasoner"] },
  { id: "openai", titleKey: "models.tpl.openai", kind: "api", apiProtocol: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1", suggestions: ["gpt-4.1", "o4-mini"] },
  { id: "anthropic", titleKey: "models.tpl.anthropic", kind: "api", apiProtocol: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", suggestions: ["claude-sonnet-4-5", "claude-opus-4-5"] },
  { id: "ollama", titleKey: "models.tpl.ollama", kind: "api", apiProtocol: "ollama", name: "Ollama", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder", suggestions: ["qwen2.5-coder", "llama3.3"] },
  { id: "claude", titleKey: "models.tpl.claude", kind: "cli", cliEngine: "claude", name: "Claude CLI", baseUrl: "", model: "", suggestions: [] },
  { id: "codex", titleKey: "models.tpl.codex", kind: "cli", cliEngine: "codex", name: "Codex CLI", baseUrl: "", model: "", suggestions: [] },
  { id: "opencode", titleKey: "models.tpl.opencode", kind: "cli", cliEngine: "opencode", name: "OpenCode CLI", baseUrl: "", model: "", suggestions: [] },
  { id: "gemini", titleKey: "models.tpl.gemini", kind: "cli", cliEngine: "gemini", name: "Gemini CLI", baseUrl: "", model: "", suggestions: [] },
  { id: "dsh", titleKey: "models.tpl.dsh", kind: "cli", cliEngine: "dsh", name: "DeepSeek Harness", baseUrl: "", model: "", suggestions: [] },
  { id: "grok", titleKey: "models.tpl.grok", kind: "cli", cliEngine: "grok", name: "Grok Build", baseUrl: "", model: "", suggestions: [] },
  { id: "pi", titleKey: "models.tpl.pi", kind: "cli", cliEngine: "pi", name: "Pi Agent", baseUrl: "", model: "", suggestions: [] },
  { id: "qwen", titleKey: "models.tpl.qwen", kind: "cli", cliEngine: "qwen", name: "Qwen Code", baseUrl: "", model: "", suggestions: [] },
  { id: "aider", titleKey: "models.tpl.aider", kind: "cli", cliEngine: "aider", name: "Aider", baseUrl: "", model: "", suggestions: [] },
  { id: "goose", titleKey: "models.tpl.goose", kind: "cli", cliEngine: "goose", name: "Goose", baseUrl: "", model: "", suggestions: [] },
  { id: "kimi", titleKey: "models.tpl.kimi", kind: "cli", cliEngine: "kimi", name: "Kimi CLI", baseUrl: "", model: "", suggestions: [] },
  { id: "cursor", titleKey: "models.tpl.cursor", kind: "cli", cliEngine: "cursor", name: "Cursor Agent", baseUrl: "", model: "", suggestions: [] },
  { id: "custom", titleKey: "models.tpl.custom", kind: "cli", cliEngine: "custom", name: "Custom CLI", baseUrl: "", model: "", suggestions: [] },
];

/** The two labeled track groups shown by "+ Add Model". */
export const TEMPLATE_GROUPS: Array<{ track: ModelProfileKind; titleKey: TranslationKey; templates: ModelTemplate[] }> = [
  { track: "api", titleKey: "models.form.groupApi", templates: MODEL_TEMPLATES.filter((t) => t.kind === "api") },
  { track: "cli", titleKey: "models.form.groupCli", templates: MODEL_TEMPLATES.filter((t) => t.kind === "cli") },
];

/** Editable form state for one ModelProfile (apiKey is write-only: blank keeps the saved key). */
export interface ProfileDraft {
  id?: string;
  name: string;
  kind: ModelProfileKind;
  cliEngine?: CliEngineId;
  cliCommand: string;
  cliArgsTemplate: string;
  apiProtocol?: ApiModelProtocol;
  baseUrl: string;
  model: string;
  effort: ReasoningEffort | "";
  apiKey: string;
  clearApiKey: boolean;
  workerAutoPool: boolean;
  builtinCli: boolean;
  hasApiKey: boolean;
  maskedApiKey?: string;
}

export function draftFromTemplate(tpl: ModelTemplate): ProfileDraft {
  return {
    name: tpl.name,
    kind: tpl.kind,
    cliEngine: tpl.cliEngine,
    cliCommand: "",
    cliArgsTemplate: "",
    apiProtocol: tpl.apiProtocol,
    baseUrl: tpl.baseUrl,
    model: tpl.model,
    effort: "",
    apiKey: "",
    clearApiKey: false,
    workerAutoPool: true,
    builtinCli: false,
    hasApiKey: false,
  };
}

export function draftFromProfile(p: PublicModelProfile): ProfileDraft {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    cliEngine: p.cliEngine,
    cliCommand: p.cliCommand ?? "",
    cliArgsTemplate: p.cliArgsTemplate ?? "",
    apiProtocol: p.apiProtocol,
    baseUrl: p.baseUrl ?? "",
    model: p.model ?? "",
    effort: p.effort ?? "",
    apiKey: "",
    clearApiKey: false,
    workerAutoPool: p.workerAutoPool,
    builtinCli: Boolean(p.builtinCli),
    hasApiKey: p.hasApiKey,
    maskedApiKey: p.maskedApiKey,
  };
}

/** Wire payload: blank apiKey is omitted so the saved key survives; clearApiKey removes it. */
export function draftToPatch(d: ProfileDraft): ModelProfilePatch {
  return {
    ...(d.id ? { id: d.id } : {}),
    name: d.name.trim() || undefined,
    kind: d.kind,
    ...(d.cliEngine ? { cliEngine: d.cliEngine } : {}),
    ...(d.cliEngine === "custom"
      ? { cliCommand: d.cliCommand.trim(), cliArgsTemplate: d.cliArgsTemplate.trim() }
      : {}),
    ...(d.apiProtocol ? { apiProtocol: d.apiProtocol } : {}),
    baseUrl: d.baseUrl.trim(),
    model: d.model.trim(),
    ...(d.effort ? { effort: d.effort } : {}),
    ...(d.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {}),
    ...(d.clearApiKey ? { clearApiKey: true } : {}),
    workerAutoPool: d.workerAutoPool,
  };
}

/** Test payload mirrors the draft; a saved key is reused unless a new one is typed or cleared. */
export function draftToTestPayload(d: ProfileDraft): ModelProfilePatch & { useSavedKey?: boolean } {
  const { clearApiKey: _clear, ...patch } = draftToPatch(d);
  return { ...patch, useSavedKey: d.hasApiKey && !d.apiKey.trim() && !d.clearApiKey };
}

/** Driver engine a profile maps to (used to derive repo preferred*Engine from a role binding). */
export function profileEngine(p: Pick<PublicModelProfile, "kind" | "cliEngine">): CliEngineId | "api" {
  return p.kind === "cli" ? (p.cliEngine ?? "claude") : "api";
}

/** Option label for the compact model pickers (Home composer / Deep-Dive steer bar). */
export function formatProfileOption(p: PublicModelProfile): string {
  const tag = p.kind === "cli" ? `CLI · ${p.cliEngine ?? "claude"}` : `API · ${p.apiProtocol ?? "openai"}`;
  return `${p.name} (${tag}${p.model ? ` · ${p.model}` : ""})`;
}

export function hostOf(baseUrl?: string): string {
  if (!baseUrl?.trim()) return "";
  try {
    return new URL(baseUrl.trim()).host;
  } catch {
    return baseUrl.trim();
  }
}
