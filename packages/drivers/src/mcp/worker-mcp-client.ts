// v1.9.5 Zero-SDK JSON-RPC 2.0 MCP client (stdio & Streamable HTTP) with strict read-only filtering.
import { spawn } from "node:child_process";
import {
  sanitizeMcpToolSegment,
  shouldFilterMcpToolForStage,
  type StageKind,
  type WorkerMcpServerConfig,
} from "@super-work/core";
import type { ApiToolResult, ApiToolSpec } from "../workers/api-worker-tools.ts";

export interface DiscoveredMcpTool {
  qualifiedName: string;
  serverId: string;
  serverName: string;
  rawToolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  server: WorkerMcpServerConfig;
}

const MAX_MCP_OUTPUT_CHARS = 18_000;

function clipOutput(text: string): string {
  return text.length <= MAX_MCP_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_MCP_OUTPUT_CHARS)}\n…[truncated ${text.length - MAX_MCP_OUTPUT_CHARS} chars]`;
}

function parseJsonOrSsePayload(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as Record<string, unknown>;
  }
  const dataLines = trimmed
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter(Boolean);
  for (let i = dataLines.length - 1; i >= 0; i -= 1) {
    try {
      const obj = JSON.parse(dataLines[i]!) as Record<string, unknown>;
      if ("result" in obj || "error" in obj) return obj;
    } catch {
      // continue
    }
  }
  throw new Error(`Unexpected MCP HTTP response: ${trimmed.slice(0, 200)}`);
}

async function rpcOverHttp(
  server: WorkerMcpServerConfig,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 10_000,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (!server.url) throw new Error(`MCP server '${server.name}' is missing url`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort("mcp_http_timeout"), timeoutMs);
  const onParentAbort = () => ctrl.abort(signal?.reason);
  signal?.addEventListener("abort", onParentAbort, { once: true });

  try {
    const res = await fetch(server.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(server.headers ?? {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status} from ${server.name}`);
    }
    const text = await res.text();
    const msg = parseJsonOrSsePayload(text);
    if (msg.error && typeof msg.error === "object") {
      throw new Error(String((msg.error as { message?: string }).message ?? "MCP RPC error"));
    }
    return (msg.result as Record<string, unknown>) ?? {};
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

async function withStdioSession<T>(
  server: WorkerMcpServerConfig,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  fn: (sendRpc: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>) => Promise<T>,
): Promise<T> {
  if (!server.command?.trim()) {
    throw new Error(`MCP server '${server.name}' is missing stdio command`);
  }
  const env: NodeJS.ProcessEnv = { ...process.env, ...(server.env ?? {}) };
  delete env.SUPER_WORK_TOKEN;
  delete env.SUPER_WORK_LLM_API_KEY;

  const child = spawn(server.command, server.args ?? [], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let nextId = 1;
  let stdoutBuf = "";
  const pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();

  const rejectAll = (err: Error) => {
    for (const [, p] of pending) p.reject(err);
    pending.clear();
  };

  child.stdout?.on("data", (chunk: Buffer | string) => {
    stdoutBuf += String(chunk);
    let nl = stdoutBuf.indexOf("\n");
    while (nl >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (line.startsWith("{")) {
        try {
          const parsed = JSON.parse(line) as {
            id?: number;
            result?: Record<string, unknown>;
            error?: { message?: string };
          };
          if (typeof parsed.id === "number") {
            const waiter = pending.get(parsed.id);
            if (waiter) {
              pending.delete(parsed.id);
              if (parsed.error) {
                waiter.reject(new Error(parsed.error.message ?? "MCP stdio error"));
              } else {
                waiter.resolve(parsed.result ?? {});
              }
            }
          }
        } catch {
          // ignore non-JSON log lines
        }
      }
      nl = stdoutBuf.indexOf("\n");
    }
  });

  child.once("error", (err) => rejectAll(err));
  child.once("exit", (code) =>
    rejectAll(new Error(`MCP stdio server '${server.name}' exited (code=${code ?? "null"})`)),
  );

  const onAbort = () => {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    rejectAll(new Error(`Aborted MCP stdio call to '${server.name}'`));
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const sendRpc = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((res, rej) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`Timed out (${timeoutMs}ms) calling ${server.name}.${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          res(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          rej(e);
        },
      });
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    await sendRpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "super-work-worker-bridge", version: "1.9.5" },
    });
    child.stdin?.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`,
    );
    return await fn(sendRpc);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      child.stdin?.end();
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 300).unref();
  }
}

export async function listServerMcpTools(input: {
  server: WorkerMcpServerConfig;
  stage: StageKind;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<DiscoveredMcpTool[]> {
  const { server, stage, cwd } = input;
  const timeoutMs = input.timeoutMs ?? 8_000;
  let rawTools: Array<Record<string, unknown>> = [];

  if (server.transport === "http") {
    await rpcOverHttp(
      server,
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "super-work-worker-bridge", version: "1.9.5" },
      },
      timeoutMs,
      input.signal,
    ).catch(() => ({}));
    const res = await rpcOverHttp(server, "tools/list", {}, timeoutMs, input.signal);
    if (Array.isArray(res.tools)) rawTools = res.tools as Array<Record<string, unknown>>;
  } else {
    rawTools = await withStdioSession(server, cwd, timeoutMs, input.signal, async (sendRpc) => {
      const res = await sendRpc("tools/list", {});
      return Array.isArray(res.tools) ? (res.tools as Array<Record<string, unknown>>) : [];
    });
  }

  const serverSeg = sanitizeMcpToolSegment(server.name);
  const filtered: DiscoveredMcpTool[] = [];

  for (const raw of rawTools) {
    const rawName = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!rawName) continue;
    const desc = typeof raw.description === "string" ? raw.description.trim() : "";
    const annotations =
      raw.annotations && typeof raw.annotations === "object"
        ? (raw.annotations as { readOnlyHint?: boolean; destructiveHint?: boolean })
        : undefined;

    if (!shouldFilterMcpToolForStage(server, stage, { name: rawName, description: desc, annotations })) {
      continue;
    }

    const schema =
      raw.inputSchema && typeof raw.inputSchema === "object"
        ? (raw.inputSchema as Record<string, unknown>)
        : { type: "object", properties: {} };

    filtered.push({
      qualifiedName: `mcp__${serverSeg}__${sanitizeMcpToolSegment(rawName)}`,
      serverId: server.id,
      serverName: server.name,
      rawToolName: rawName,
      description: `[MCP:${server.name}] ${desc || rawName}`.slice(0, 480),
      inputSchema: schema,
      server,
    });
  }

  return filtered;
}

export async function discoverBridgedMcpTools(input: {
  servers: WorkerMcpServerConfig[] | undefined;
  stage: StageKind;
  cwd: string;
  signal?: AbortSignal;
}): Promise<{
  tools: DiscoveredMcpTool[];
  apiSpecs: ApiToolSpec[];
  promptSummary: string;
}> {
  if (!input.servers || input.servers.length === 0) {
    return { tools: [], apiSpecs: [], promptSummary: "" };
  }

  const results = await Promise.all(
    input.servers.map((server) =>
      listServerMcpTools({
        server,
        stage: input.stage,
        cwd: input.cwd,
        signal: input.signal,
      }).catch(() => [] as DiscoveredMcpTool[]),
    ),
  );

  const tools = results.flat().slice(0, 32);
  const apiSpecs: ApiToolSpec[] = tools.map((t) => ({
    name: t.qualifiedName,
    description: t.description,
    parameters: t.inputSchema,
  }));

  const promptSummary =
    tools.length > 0
      ? [
          `Authorized read-only MCP tools (${tools.length} tool(s) across ${input.servers.length} server(s)):`,
          ...tools.map((t) => `- \`${t.qualifiedName}\` (${t.serverName} -> ${t.rawToolName}): ${t.description}`),
          `Safety guardrail: ONLY read-only queries are permitted; never attempt external mutations via MCP.`,
        ].join("\n")
      : "";

  return { tools, apiSpecs, promptSummary };
}

export async function callBridgedMcpTool(input: {
  tool: DiscoveredMcpTool;
  stage: StageKind;
  args: Record<string, unknown>;
  cwd: string;
  signal?: AbortSignal;
}): Promise<ApiToolResult> {
  const { tool, stage, args, cwd, signal } = input;
  // Double-enforce stage & readOnlyFilter at execution time
  if (!shouldFilterMcpToolForStage(tool.server, stage, { name: tool.rawToolName, description: tool.description })) {
    return {
      isError: true,
      output: `Blocked by read-only MCP safety filter: '${tool.rawToolName}' is not permitted in stage '${stage}'.`,
    };
  }

  try {
    const res =
      tool.server.transport === "http"
        ? await rpcOverHttp(
            tool.server,
            "tools/call",
            { name: tool.rawToolName, arguments: args },
            15_000,
            signal,
          )
        : await withStdioSession(tool.server, cwd, 15_000, signal, (sendRpc) =>
            sendRpc("tools/call", { name: tool.rawToolName, arguments: args }),
          );

    const isError = Boolean(res.isError);
    if (Array.isArray(res.content)) {
      const textParts = (res.content as Array<Record<string, unknown>>)
        .map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c)))
        .join("\n");
      return { isError, output: clipOutput(textParts || "(empty MCP result)") };
    }
    return { isError, output: clipOutput(JSON.stringify(res)) };
  } catch (err) {
    return {
      isError: true,
      output: `MCP tool '${tool.qualifiedName}' failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
