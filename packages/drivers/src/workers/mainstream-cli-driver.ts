import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerDriver, WorkerEngineId, WorkerStreamEvent, WorkerTurnInput } from "@super-work/core";
import { nowIso } from "@super-work/core";
import { wrapCommandWithOsSandbox } from "../sandbox/os-sandbox.ts";
import { relayExtraEnv } from "./relay-env.ts";
import { readLinesFromStream, truncateText } from "./stream-utils.ts";

export type MainstreamCliEngine =
  | "dsh"
  | "grok"
  | "pi"
  | "qwen"
  | "aider"
  | "goose"
  | "kimi"
  | "cursor";

/** Ensure `node` is reachable on PATH (for `#!/usr/bin/env node` CLIs such as `@deepseek-ai/dsh` under nvm/homebrew). */
export function augmentPathWithNodeBin(basePath?: string, homeDir: string = homedir()): string {
  const current = basePath ?? process.env.PATH ?? "";
  if (Bun.which("node", { PATH: current })) return current;
  const candidates: string[] = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(homeDir, ".volta", "bin"),
    join(homeDir, ".fnm", "current", "bin"),
    join(homeDir, ".local", "bin"),
  ];
  try {
    const nvmDir = join(homeDir, ".nvm", "versions", "node");
    if (existsSync(nvmDir)) {
      const versions = readdirSync(nvmDir).sort().reverse();
      for (const v of versions) {
        candidates.unshift(join(nvmDir, v, "bin"));
      }
    }
  } catch {
    // Ignore unreadable nvm dir
  }
  const hit = candidates.find((dir) => existsSync(join(dir, "node")));
  return hit ? (current ? `${hit}:${current}` : hit) : current;
}

/**
 * Resolve DeepSeek Harness (`dsh`) on PATH or inside `$DSH_HOME/profiles/node_modules`
 * (where `@deepseek-ai/dsh` installs its profile bundle).
 */
export function resolveDshCliBinary(
  whichFn: (bin: string) => string | null = (bin) => Bun.which(bin),
  homeDir: string = homedir(),
  allowHomeFallback = true,
): string | null {
  const onPath = whichFn("dsh");
  if (onPath) return onPath;
  if (!allowHomeFallback) return null;
  const dshHome = process.env.DSH_HOME?.trim() || join(homeDir, ".dsh");
  const fallbacks = [
    join(dshHome, "profiles", "node_modules", ".bin", "dsh"),
    join(dshHome, "profiles", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"),
  ];
  for (const cand of fallbacks) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

/** Resolve `cursor-agent` or a verified non-grok `agent` binary on PATH. */
export async function resolveCursorCliBinary(
  whichFn: (bin: string) => string | null = (bin) => Bun.which(bin),
): Promise<string | null> {
  const explicit = whichFn("cursor-agent");
  if (explicit) return explicit;
  const generic = whichFn("agent");
  if (!generic) return null;
  try {
    const proc = Bun.spawn([generic, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const combined = `${out}\n${err}`.toLowerCase();
    // Grok Build installs `~/.local/bin/agent` symlink; never misclassify it as Cursor Agent.
    if (combined.includes("grok")) return null;
    if (combined.includes("cursor") || combined.includes("anysphere")) return generic;
  } catch {
    return null;
  }
  return null;
}

export function buildMainstreamCliArgs(
  engine: MainstreamCliEngine,
  input: WorkerTurnInput,
  opts?: { dshPatchPath?: string },
): string[] {
  const readOnly = input.stage === "plan" || input.stage === "review";
  const model = input.model?.trim() || undefined;
  const session = input.nativeSessionId?.trim() || undefined;

  switch (engine) {
    case "dsh": {
      const args = ["--profile", "headless"];
      if (opts?.dshPatchPath) {
        args.push("--patch", opts.dshPatchPath);
      }
      args.push("--", input.prompt);
      return args;
    }
    case "grok": {
      const args = ["--output-format", "streaming-json"];
      if (readOnly) {
        args.push("--disallowed-tools", "Write,Edit,MultiEdit");
      } else {
        args.push("--no-plan", "--always-approve");
      }
      if (model) args.push("-m", model);
      if (session) args.push("-c");
      args.push(input.prompt);
      return args;
    }
    case "pi": {
      const args = ["--print", "--mode", "json"];
      if (readOnly) {
        args.push("--tools", "read,bash");
      }
      if (model) {
        args.push("--model", input.effort ? `${model}:${input.effort}` : model);
      } else if (input.effort) {
        args.push("--thinking", input.effort);
      }
      if (input.apiKey?.trim()) {
        args.push("--api-key", input.apiKey.trim());
      }
      if (session) {
        args.push("--session-id", session);
      }
      args.push("--", input.prompt);
      return args;
    }
    case "qwen": {
      const args = ["--approval-mode", readOnly ? "plan" : "yolo", "-o", "stream-json"];
      if (model) args.push("-m", model);
      args.push(input.prompt);
      return args;
    }
    case "aider": {
      const args = ["--yes-always", "--no-auto-commits", "--no-pretty"];
      if (readOnly) args.push("--chat-mode", "ask");
      if (model) args.push("--model", model);
      args.push("--message", input.prompt);
      return args;
    }
    case "goose": {
      const args = ["-p", "--output-format", "stream-json"];
      if (model) args.push("--model", model);
      args.push(input.prompt);
      return args;
    }
    case "kimi": {
      const args = ["-p", input.prompt, "--output-format", "stream-json"];
      if (model) args.push("--model", model);
      if (session) args.push("-r", session);
      return args;
    }
    case "cursor": {
      const args = ["-p", "--output-format", "stream-json"];
      if (readOnly) {
        args.push("--mode", "plan");
      } else {
        args.push("--force");
      }
      if (model) args.push("--model", model);
      args.push(input.prompt);
      return args;
    }
  }
}

export function buildCustomCliArgs(input: WorkerTurnInput): string[] {
  const tpl = input.cliArgsTemplate?.trim();
  const model = input.model?.trim() ?? "";
  if (!tpl) {
    return [...(model ? ["--model", model] : []), input.prompt];
  }
  const tokens = tpl.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  let promptIncluded = false;
  const args: string[] = [];
  for (const raw of tokens) {
    const clean = raw.replace(/^"(.*)"$/, "$1");
    if (clean.includes("{prompt}")) promptIncluded = true;
    if (clean === "{model}" && !model) continue;
    const expanded = clean
      .replaceAll("{prompt}", input.prompt)
      .replaceAll("{model}", model)
      .replaceAll("{cwd}", input.worktreePath)
      .replaceAll("{stage}", input.stage);
    if (expanded) args.push(expanded);
  }
  if (!promptIncluded) {
    args.push(input.prompt);
  }
  return args;
}

/**
 * Universal JSONL / streaming-json event parser supporting Grok Build, Pi, Qwen Code,
 * Goose, Kimi CLI, Cursor Agent, and plain-text CLIs (Aider / Custom CLI).
 */
export function parseGenericCliStreamLine(
  line: string,
  state: { sessionEmitted: boolean; fullTextParts: string[] },
): WorkerStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  const ts = nowIso();

  if (!trimmed.startsWith("{")) {
    state.fullTextParts.push(line);
    return [{ type: "text", text: truncateText(line, 400), timestamp: ts }];
  }

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    state.fullTextParts.push(line);
    return [{ type: "text", text: truncateText(line, 400), timestamp: ts }];
  }

  const events: WorkerStreamEvent[] = [];
  const metaObj = obj.meta && typeof obj.meta === "object" ? (obj.meta as Record<string, unknown>) : undefined;
  const sessionId = [obj.session_id, obj.sessionId, obj.sessionID, metaObj?.session_id]
    .find((v): v is string => typeof v === "string" && v.trim().length > 0)
    ?.trim();

  if (sessionId && !state.sessionEmitted) {
    state.sessionEmitted = true;
    events.push({ type: "session_started", nativeSessionId: sessionId, timestamp: ts });
  }

  const type = String(obj.type ?? obj.event ?? "").toLowerCase();

  if (
    type === "tool_use" ||
    type === "tool_call" ||
    type === "tool_execution_start" ||
    type === "tool_start"
  ) {
    const toolName = String(obj.toolName ?? obj.tool_name ?? obj.name ?? "tool");
    const rawArgs = obj.args ?? obj.input ?? obj.arguments ?? {};
    events.push({
      type: "tool_use",
      toolName,
      inputSummary: truncateText(
        typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs),
        240,
      ),
      timestamp: ts,
    });
    return events;
  }

  if (type === "tool_result" || type === "tool_execution_end" || type === "tool_end") {
    const toolName = String(obj.toolName ?? obj.tool_name ?? obj.name ?? "tool");
    const isError = Boolean(obj.isError ?? obj.is_error ?? obj.status === "error");
    const out = obj.result ?? obj.output ?? obj.content ?? (isError ? "failed" : "done");
    events.push({
      type: "tool_result",
      toolName,
      isError,
      outputSummary: truncateText(typeof out === "string" ? out : JSON.stringify(out), 240),
      timestamp: ts,
    });
    return events;
  }

  if (type === "thinking" || type === "reasoning" || type === "thought") {
    const text = String(obj.thinking ?? obj.text ?? obj.delta ?? "").trim();
    if (text) {
      events.push({ type: "thought", text: truncateText(text, 600), timestamp: ts });
    }
    return events;
  }

  if (typeof obj.total_cost_usd === "number" || typeof obj.costUsd === "number") {
    const costUsd = Number(obj.total_cost_usd ?? obj.costUsd ?? 0);
    if (Number.isFinite(costUsd) && costUsd > 0) {
      events.push({ type: "usage", costUsd, timestamp: ts });
    }
  }

  const msg =
    obj.message && typeof obj.message === "object"
      ? (obj.message as Record<string, unknown>)
      : undefined;
  let extractedText = "";
  for (const cand of [obj.result, obj.response, obj.text, obj.delta, obj.content, msg?.content]) {
    if (typeof cand === "string" && cand.trim()) {
      extractedText = cand;
      break;
    }
    if (Array.isArray(cand)) {
      const joined = cand
        .map((part) => {
          if (typeof part === "string") return part;
          if (part && typeof part === "object") {
            const rec = part as Record<string, unknown>;
            if (rec.type === "tool_use" && typeof rec.name === "string") {
              events.push({
                type: "tool_use",
                toolName: rec.name,
                inputSummary: truncateText(JSON.stringify(rec.input ?? {}), 240),
                timestamp: ts,
              });
              return "";
            }
            return typeof rec.text === "string" ? rec.text : "";
          }
          return "";
        })
        .join("");
      if (joined.trim()) {
        extractedText = joined;
        break;
      }
    }
  }

  if (extractedText) {
    state.fullTextParts.push(extractedText);
    events.push({ type: "text", text: truncateText(extractedText, 600), timestamp: ts });
  }

  return events;
}

async function* executeCliSubprocessTurn(params: {
  engine: WorkerEngineId;
  binary: string;
  args: string[];
  input: WorkerTurnInput;
  signal: AbortSignal;
}): AsyncGenerator<WorkerStreamEvent> {
  const { engine, binary, args, input, signal } = params;
  const relay = relayExtraEnv(engine, input);
  const extraEnv: NodeJS.ProcessEnv = {
    PATH: augmentPathWithNodeBin(process.env.PATH),
    ...(engine === "dsh"
      ? {
          DSH_TELEMETRY_DISABLED: "1",
          DSH_PERMISSION_MODE: "danger-full-access",
        }
      : {}),
    ...("extraEnv" in relay ? relay.extraEnv : {}),
  };
  const wrapped = wrapCommandWithOsSandbox({
    commandArgv: [binary, ...args],
    worktreePath: input.worktreePath,
    rootRepoPath: input.rootRepoPath,
    forbiddenPaths: input.mandate.forbiddenPaths,
    readOnlyPaths: input.readOnlyPaths,
    allowNetwork: (input.sandboxMode ?? "balanced") === "strict" ? false : true,
    mode: input.sandboxMode ?? "balanced",
    engine,
    extraEnv,
  });

  const proc = Bun.spawn(wrapped.argv, {
    cwd: input.worktreePath,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: wrapped.env,
  });

  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      // Ignore already exited
    }
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const streamState = { sessionEmitted: false, fullTextParts: [] as string[] };
  let totalCostUsd = 0;
  const stderrPromise = new Response(proc.stderr).text();

  try {
    for await (const line of readLinesFromStream(proc.stdout)) {
      if (signal.aborted) break;
      const parsedEvents = parseGenericCliStreamLine(line, streamState);
      for (const ev of parsedEvents) {
        if (ev.type === "usage") {
          totalCostUsd = Math.max(totalCostUsd, ev.costUsd);
        }
        yield ev;
      }
    }

    const [exitCode, stderrText] = await Promise.all([proc.exited, stderrPromise]);
    if (signal.aborted) {
      yield { type: "error", message: `${engine} CLI turn aborted`, fatal: false, timestamp: nowIso() };
      return;
    }

    const combinedText = streamState.fullTextParts.join("\n").trim();
    if (exitCode !== 0) {
      const errDetail = truncateText(stderrText.trim() || combinedText || `exit code ${exitCode}`, 500);
      yield {
        type: "error",
        message: `${engine} CLI failed (${exitCode}): ${errDetail}`,
        fatal: true,
        timestamp: nowIso(),
      };
      return;
    }

    const summary = truncateText(combinedText || `${engine} completed ${input.stage}`, 1500);
    yield {
      type: "completed",
      summary,
      ...(totalCostUsd > 0 ? { costUsd: totalCostUsd } : {}),
      timestamp: nowIso(),
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export class MainstreamCliDriver implements WorkerDriver {
  readonly engine: MainstreamCliEngine;

  constructor(engine: MainstreamCliEngine) {
    this.engine = engine;
  }

  async isAvailable(): Promise<boolean> {
    if (this.engine === "cursor") {
      return Boolean(await resolveCursorCliBinary());
    }
    if (this.engine === "dsh") {
      return Boolean(resolveDshCliBinary());
    }
    return Boolean(Bun.which(this.engine));
  }

  async *runTurn(input: WorkerTurnInput, signal: AbortSignal): AsyncGenerator<WorkerStreamEvent> {
    const binary =
      this.engine === "cursor"
        ? await resolveCursorCliBinary()
        : this.engine === "dsh"
          ? resolveDshCliBinary()
          : Bun.which(this.engine);
    if (!binary) {
      yield {
        type: "error",
        message: `${this.engine} CLI binary not found on PATH`,
        fatal: true,
        timestamp: nowIso(),
      };
      return;
    }
    let dshPatchPath: string | undefined;
    if (this.engine === "dsh" && input.model?.trim()) {
      const rawModel = input.model.trim();
      const slashIdx = rawModel.indexOf("/");
      const provider = slashIdx > 0 ? rawModel.slice(0, slashIdx) : "deepseek-official";
      const modelName = slashIdx > 0 ? rawModel.slice(slashIdx + 1) : rawModel;
      dshPatchPath = join(tmpdir(), `sw-dsh-patch-${randomUUID()}.yml`);
      await writeFile(
        dshPatchPath,
        [
          "- id: agent-default-model",
          "  config:",
          `    provider: ${JSON.stringify(provider)}`,
          `    model: ${JSON.stringify(modelName)}`,
          "",
        ].join("\n"),
        "utf8",
      );
    }
    try {
      const args = buildMainstreamCliArgs(this.engine, input, { dshPatchPath });
      yield* executeCliSubprocessTurn({
        engine: this.engine,
        binary,
        args,
        input,
        signal,
      });
    } finally {
      if (dshPatchPath) {
        await rm(dshPatchPath, { force: true }).catch(() => {});
      }
    }
  }
}

export class CustomCliDriver implements WorkerDriver {
  readonly engine = "custom" as const;

  constructor(private readonly hasCustomProfile?: () => Promise<boolean>) {}

  async isAvailable(): Promise<boolean> {
    if (this.hasCustomProfile) {
      return this.hasCustomProfile().catch(() => false);
    }
    return true;
  }

  async *runTurn(input: WorkerTurnInput, signal: AbortSignal): AsyncGenerator<WorkerStreamEvent> {
    const rawCmd = input.cliCommand?.trim();
    if (!rawCmd) {
      yield {
        type: "error",
        message: "Custom CLI profile requires a non-empty cliCommand executable",
        fatal: true,
        timestamp: nowIso(),
      };
      return;
    }
    const binary = rawCmd.includes("/") ? rawCmd : Bun.which(rawCmd);
    if (!binary) {
      yield {
        type: "error",
        message: `Custom CLI executable '${rawCmd}' not found on PATH`,
        fatal: true,
        timestamp: nowIso(),
      };
      return;
    }
    const args = buildCustomCliArgs(input);
    yield* executeCliSubprocessTurn({
      engine: "custom",
      binary,
      args,
      input,
      signal,
    });
  }
}

export function createMainstreamCliDrivers(
  hasCustomProfile?: () => Promise<boolean>,
): WorkerDriver[] {
  const engines: MainstreamCliEngine[] = [
    "dsh",
    "grok",
    "pi",
    "qwen",
    "aider",
    "goose",
    "kimi",
    "cursor",
  ];
  return [
    ...engines.map((e) => new MainstreamCliDriver(e)),
    new CustomCliDriver(hasCustomProfile),
  ];
}
