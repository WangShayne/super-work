import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { WorkerDriver, WorkerStreamEvent, WorkerTurnInput } from "@super-work/core";
import { nowIso } from "@super-work/core";
import { createSanitizedClaudeEnv } from "../llm/control-plane-llm.ts";
import { discoverBridgedMcpTools } from "../mcp/worker-mcp-client.ts";
import { wrapCommandWithOsSandbox } from "../sandbox/os-sandbox.ts";
import { relayExtraEnv } from "./relay-env.ts";
import { readLinesFromStream, truncateText } from "./stream-utils.ts";

export function buildClaudeCliArgs(
  input: WorkerTurnInput,
  mcpBridge?: { configPath: string; allowedMcpToolNames: string[] },
): string[] {
  const args: string[] = [
    "-p",
    "--verbose",
    "--output-format",
    "stream-json",
    "--permission-prompts",
    "none",
  ];

  const extraMcpAllow =
    mcpBridge && mcpBridge.allowedMcpToolNames.length > 0
      ? `,${mcpBridge.allowedMcpToolNames.join(",")}`
      : "";

  if (input.stage === "plan") {
    args.push("--permission-mode", "plan", "--tools", "Read,Glob,Grep");
    if (extraMcpAllow) {
      args.push("--allowedTools", `Read,Glob,Grep${extraMcpAllow}`);
    }
  } else if (input.stage === "review") {
    args.push(
      "--permission-mode",
      "acceptEdits",
      "--tools",
      "Read,Glob,Grep,Bash",
      "--allowedTools",
      `Read,Glob,Grep,Bash(git diff*),Bash(git status*),Bash(git log*),Bash(git show*),Bash(bun test*),Bash(bun run typecheck*),Bash(bun run build*),Bash(npm test*),Bash(npm run *),Bash(pnpm *),Bash(npx tsc*)${extraMcpAllow}`,
      "--disallowedTools",
      "Edit,Write,Bash(git push*),Bash(git commit*),Bash(git checkout*),Bash(git reset*),Bash(gh pr *),Bash(gh issue *)",
    );
  } else {
    args.push(
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      `Bash,Read,Edit,Write,Glob,Grep${extraMcpAllow}`,
      "--disallowedTools",
      "Bash(git push*),Bash(gh pr *),Bash(gh issue *)",
    );
  }

  if (mcpBridge?.configPath) {
    args.push("--mcp-config", mcpBridge.configPath);
  }

  if (input.mandate.maxCostUsd > 0) {
    args.push("--max-budget-usd", String(input.mandate.maxCostUsd));
  }

  if (input.model?.trim()) {
    args.push("--model", input.model.trim());
  }

  if (input.effort) {
    args.push("--effort", input.effort);
  }

  if (input.nativeSessionId) {
    args.push("--resume", input.nativeSessionId);
  }

  const allowedImageDirs = new Set<string>();
  for (const imgPath of (input.imagePaths ?? []).slice(0, 4)) {
    if (imgPath && existsSync(imgPath)) {
      allowedImageDirs.add(dirname(imgPath));
    }
  }
  for (const dir of allowedImageDirs) {
    args.push("--add-dir", dir);
  }

  args.push(
    input.stage === "plan"
      ? `${input.prompt}\n\nPLAN OUTPUT CONTRACT: Do NOT invoke Write or create files such as ~/.claude/plans/*.md. Output the full structured plan directly in your response text.`
      : input.prompt,
  );
  return args;
}

/** Running per-turn state shared across parseClaudeStreamLine calls. */
export interface ClaudeStreamParseState {
  cumulativeEstimatedCostUsd?: number;
  cumulativeInputTokens?: number;
  cumulativeOutputTokens?: number;
  /** Assistant message ids already billed (one message may span several stream lines). */
  seenMessageIds?: Set<string>;
}

// Conservative Sonnet-class USD per million tokens; the final result.total_cost_usd is authoritative.
const EST_INPUT_USD_PER_MTOK = 3;
const EST_OUTPUT_USD_PER_MTOK = 15;
const EST_CACHE_READ_USD_PER_MTOK = 0.3;
const EST_CACHE_WRITE_USD_PER_MTOK = 3.75;

export function estimateClaudeUsageCostUsd(usage: {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}): number {
  const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  return (
    (n(usage.input_tokens) * EST_INPUT_USD_PER_MTOK +
      n(usage.output_tokens) * EST_OUTPUT_USD_PER_MTOK +
      n(usage.cache_read_input_tokens) * EST_CACHE_READ_USD_PER_MTOK +
      n(usage.cache_creation_input_tokens) * EST_CACHE_WRITE_USD_PER_MTOK) /
    1_000_000
  );
}

export function parseClaudeStreamLine(
  line: string,
  state?: ClaudeStreamParseState,
): WorkerStreamEvent[] {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }

  const ts = nowIso();
  const events: WorkerStreamEvent[] = [];
  const type = String(obj.type ?? "");

  if (type === "system" && typeof obj.session_id === "string") {
    events.push({ type: "session_started", nativeSessionId: obj.session_id, timestamp: ts });
    return events;
  }

  if (type === "assistant" && obj.message && typeof obj.message === "object") {
    const msg = obj.message as {
      id?: unknown;
      content?: Array<Record<string, unknown>>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    if (state && msg.usage && typeof msg.usage === "object") {
      const msgId = typeof msg.id === "string" ? msg.id : undefined;
      const seen = (state.seenMessageIds ??= new Set<string>());
      if (!msgId || !seen.has(msgId)) {
        if (msgId) seen.add(msgId);
        const delta = estimateClaudeUsageCostUsd(msg.usage);
        if (delta > 0) {
          const u = msg.usage;
          const inTok =
            (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          state.cumulativeEstimatedCostUsd = (state.cumulativeEstimatedCostUsd ?? 0) + delta;
          state.cumulativeInputTokens = (state.cumulativeInputTokens ?? 0) + inTok;
          state.cumulativeOutputTokens = (state.cumulativeOutputTokens ?? 0) + (u.output_tokens ?? 0);
          events.push({
            type: "usage",
            costUsd: state.cumulativeEstimatedCostUsd,
            inputTokens: state.cumulativeInputTokens,
            outputTokens: state.cumulativeOutputTokens,
            timestamp: ts,
          });
        }
      }
    }
    for (const block of blocks) {
      const bType = String(block.type ?? "");
      if (bType === "thinking" && typeof block.thinking === "string") {
        events.push({ type: "thought", text: truncateText(block.thinking, 600), timestamp: ts });
      } else if (bType === "text" && typeof block.text === "string") {
        events.push({ type: "text", text: block.text, timestamp: ts });
      } else if (bType === "tool_use") {
        events.push({
          type: "tool_use",
          toolName: String(block.name ?? "tool"),
          inputSummary: truncateText(JSON.stringify(block.input ?? {}), 240),
          timestamp: ts,
        });
      }
    }
    return events;
  }

  if (type === "user" && obj.message && typeof obj.message === "object") {
    const msg = obj.message as { content?: Array<Record<string, unknown>> };
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    for (const block of blocks) {
      if (block.type === "tool_result") {
        const contentStr =
          typeof block.content === "string"
            ? block.content
            : JSON.stringify(block.content ?? "");
        events.push({
          type: "tool_result",
          toolName: String(block.tool_use_id ?? "tool"),
          isError: Boolean(block.is_error),
          outputSummary: truncateText(contentStr, 300),
          timestamp: ts,
        });
      }
    }
    return events;
  }

  if (type === "result") {
    // result.total_cost_usd is authoritative and overrides the running estimate.
    const costUsd = typeof obj.total_cost_usd === "number" ? obj.total_cost_usd : undefined;
    if (typeof costUsd === "number") {
      if (state) state.cumulativeEstimatedCostUsd = costUsd;
      events.push({ type: "usage", costUsd, timestamp: ts });
    }
    if (obj.is_error) {
      events.push({
        type: "error",
        message: truncateText(String(obj.result ?? "Claude execution failed"), 500),
        fatal: true,
        timestamp: ts,
      });
    } else {
      events.push({
        type: "completed",
        summary: truncateText(String(obj.result ?? "Completed"), 1500),
        costUsd,
        timestamp: ts,
      });
    }
  }

  return events;
}

export class ClaudeCodeDriver implements WorkerDriver {
  readonly engine = "claude" as const;

  constructor(private readonly binaryPath = "claude") {}

  async isAvailable(): Promise<boolean> {
    return Boolean(Bun.which(this.binaryPath));
  }

  async *runTurn(input: WorkerTurnInput, signal: AbortSignal): AsyncGenerator<WorkerStreamEvent> {
    let tempMcpConfigPath: string | null = null;
    let mcpBridge: { configPath: string; allowedMcpToolNames: string[] } | undefined;
    if (input.mcpServers && input.mcpServers.length > 0) {
      const discovered = await discoverBridgedMcpTools({
        servers: input.mcpServers,
        stage: input.stage,
        cwd: input.worktreePath,
        signal,
      }).catch(() => ({ tools: [], apiSpecs: [], promptSummary: "" }));
      if (discovered.tools.length > 0) {
        const mcpServersJson: Record<string, unknown> = {};
        for (const srv of input.mcpServers) {
          if (srv.transport === "http" && srv.url) {
            mcpServersJson[srv.name] = {
              type: "http",
              url: srv.url,
              ...(srv.headers ? { headers: srv.headers } : {}),
            };
          } else if (srv.command) {
            mcpServersJson[srv.name] = {
              command: srv.command,
              ...(srv.args?.length ? { args: srv.args } : {}),
              ...(srv.env ? { env: srv.env } : {}),
            };
          }
        }
        tempMcpConfigPath = join(tmpdir(), `sw-claude-mcp-${input.stageRunId}.json`);
        await writeFile(tempMcpConfigPath, JSON.stringify({ mcpServers: mcpServersJson }, null, 2), "utf8");
        mcpBridge = {
          configPath: tempMcpConfigPath,
          allowedMcpToolNames: discovered.tools.map((t) => `mcp__${t.serverName}__${t.rawToolName}`),
        };
      }
    }

    const args = buildClaudeCliArgs(input, mcpBridge);
    const extraReadOnly = [
      ...(input.readOnlyPaths ?? []),
      ...(tempMcpConfigPath ? [tempMcpConfigPath] : []),
    ];
    const wrapped = wrapCommandWithOsSandbox({
      commandArgv: [this.binaryPath, ...args],
      worktreePath: input.worktreePath,
      rootRepoPath: input.rootRepoPath,
      mode: input.sandboxMode ?? "balanced",
      forbiddenPaths: input.mandate.forbiddenPaths,
      readOnlyPaths: extraReadOnly.length > 0 ? extraReadOnly : undefined,
      allowNetwork: (input.sandboxMode ?? "balanced") === "strict" ? false : true,
      engine: "claude",
      baseEnv: createSanitizedClaudeEnv(),
      ...relayExtraEnv("claude", input),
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

    let sawCompletion = false;
    const parseState: ClaudeStreamParseState = { cumulativeEstimatedCostUsd: 0 };
    const stderrPromise = new Response(proc.stderr).text();

    try {
      for await (const line of readLinesFromStream(proc.stdout)) {
        if (signal.aborted) break;
        const parsed = parseClaudeStreamLine(line, parseState);
        for (const ev of parsed) {
          if (ev.type === "completed" || ev.type === "error") {
            sawCompletion = true;
          }
          yield ev;
        }
      }

      const [exitCode, stderrText] = await Promise.all([proc.exited, stderrPromise]);
      if (!signal.aborted && !sawCompletion && exitCode !== 0) {
        yield {
          type: "error",
          message: truncateText(stderrText || `claude exited with code ${exitCode}`, 500),
          fatal: true,
          timestamp: nowIso(),
        };
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (tempMcpConfigPath) {
        await rm(tempMcpConfigPath, { force: true }).catch(() => {});
      }
    }
  }
}
