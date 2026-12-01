// v1.9.5 Non-destructive scanner & importer for local Claude / Cursor / Codex / .mcp.json MCP configs.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { sanitizeMcpToolSegment, type WorkerMcpServerConfig } from "@super-work/core";

function parseJsonMcpObject(
  serversObj: Record<string, unknown>,
  source: WorkerMcpServerConfig["importedFrom"],
): WorkerMcpServerConfig[] {
  const out: WorkerMcpServerConfig[] = [];
  for (const [name, rawVal] of Object.entries(serversObj)) {
    if (!rawVal || typeof rawVal !== "object") continue;
    if (name.trim().toLowerCase() === "super-work") continue;
    const entry = rawVal as Record<string, unknown>;
    if (entry.disabled === true) continue;

    const url =
      typeof entry.url === "string"
        ? entry.url.trim()
        : typeof entry.serverUrl === "string"
          ? entry.serverUrl.trim()
          : "";
    const command = typeof entry.command === "string" ? entry.command.trim() : "";
    if (!url && !command) continue;

    const args = Array.isArray(entry.args)
      ? entry.args.map((a) => String(a)).filter((a) => a.length > 0)
      : undefined;
    const env =
      entry.env && typeof entry.env === "object"
        ? Object.fromEntries(
            Object.entries(entry.env as Record<string, unknown>)
              .filter(([, v]) => typeof v === "string" && v.length > 0)
              .map(([k, v]) => [k, String(v)]),
          )
        : undefined;
    const headers =
      entry.headers && typeof entry.headers === "object"
        ? Object.fromEntries(
            Object.entries(entry.headers as Record<string, unknown>)
              .filter(([, v]) => typeof v === "string" && v.length > 0)
              .map(([k, v]) => [k, String(v)]),
          )
        : undefined;

    // Also skip stdio commands pointing at super-work mcp itself
    if (args?.some((a) => a.includes("super-work") && a.includes("mcp"))) {
      continue;
    }

    const id = `mcp_${source ?? "local"}_${sanitizeMcpToolSegment(name).toLowerCase()}`;
    out.push({
      id,
      name: name.trim(),
      transport: url ? "http" : "stdio",
      ...(command ? { command } : {}),
      ...(args && args.length > 0 ? { args } : {}),
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      ...(url ? { url } : {}),
      ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      enabled: true,
      readOnlyFilter: true,
      importedFrom: source,
    });
  }
  return out;
}

export function parseCodexTomlMcpServers(rawToml: string): WorkerMcpServerConfig[] {
  const out: WorkerMcpServerConfig[] = [];
  const lines = rawToml.replace(/\r\n/g, "\n").split("\n");
  let currentServer: string | null = null;
  let inEnvSubtable = false;
  const map = new Map<
    string,
    { command?: string; args?: string[]; url?: string; env: Record<string, string> }
  >();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      const sec = secMatch[1]!.trim();
      const envMatch = /^mcp_servers\.([a-zA-Z0-9_-]+)\.env$/.exec(sec);
      const srvMatch = /^mcp_servers\.([a-zA-Z0-9_-]+)$/.exec(sec);
      if (envMatch) {
        currentServer = envMatch[1]!;
        inEnvSubtable = true;
        if (!map.has(currentServer)) map.set(currentServer, { env: {} });
      } else if (srvMatch) {
        currentServer = srvMatch[1]!;
        inEnvSubtable = false;
        if (!map.has(currentServer)) map.set(currentServer, { env: {} });
      } else {
        currentServer = null;
        inEnvSubtable = false;
      }
      continue;
    }

    if (!currentServer) continue;
    const rec = map.get(currentServer)!;
    const kv = /^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!;
    const valRaw = kv[2]!.trim();

    if (inEnvSubtable) {
      const strVal = valRaw.replace(/^["']|["']$/g, "");
      if (strVal) rec.env[key] = strVal;
      continue;
    }

    if (key === "command") {
      rec.command = valRaw.replace(/^["']|["']$/g, "");
    } else if (key === "url") {
      rec.url = valRaw.replace(/^["']|["']$/g, "");
    } else if (key === "args" && valRaw.startsWith("[")) {
      try {
        const parsed = JSON.parse(valRaw.replace(/'/g, '"'));
        if (Array.isArray(parsed)) {
          rec.args = parsed.map(String);
        }
      } catch {
        // ignore malformed array
      }
    }
  }

  for (const [name, data] of map.entries()) {
    if (name.toLowerCase() === "super-work") continue;
    if (!data.command && !data.url) continue;
    if (data.args?.some((a) => a.includes("super-work") && a.includes("mcp"))) continue;
    out.push({
      id: `mcp_codex_${sanitizeMcpToolSegment(name).toLowerCase()}`,
      name,
      transport: data.url ? "http" : "stdio",
      ...(data.command ? { command: data.command } : {}),
      ...(data.args?.length ? { args: data.args } : {}),
      ...(data.url ? { url: data.url } : {}),
      ...(Object.keys(data.env).length > 0 ? { env: data.env } : {}),
      enabled: true,
      readOnlyFilter: true,
      importedFrom: "codex",
    });
  }
  return out;
}

export async function scanLocalMcpClientConfigs(options?: {
  homeDir?: string;
  repoRootPaths?: string[];
}): Promise<WorkerMcpServerConfig[]> {
  const home = options?.homeDir ?? homedir();
  const discovered: WorkerMcpServerConfig[] = [];

  const jsonCandidates: Array<{
    path: string;
    source: WorkerMcpServerConfig["importedFrom"];
  }> = [
    { path: join(home, ".claude.json"), source: "claude" },
    { path: join(home, ".cursor", "mcp.json"), source: "cursor" },
    ...(options?.repoRootPaths ?? []).map((r) => ({
      path: join(r, ".mcp.json"),
      source: "repo_mcp" as const,
    })),
  ];

  for (const cand of jsonCandidates) {
    if (!existsSync(cand.path)) continue;
    try {
      const raw = JSON.parse(await readFile(cand.path, "utf8")) as Record<string, unknown>;
      if (raw.mcpServers && typeof raw.mcpServers === "object") {
        discovered.push(
          ...parseJsonMcpObject(raw.mcpServers as Record<string, unknown>, cand.source),
        );
      }
    } catch {
      // Ignore unreadable or malformed JSON
    }
  }

  const codexToml = join(home, ".codex", "config.toml");
  if (existsSync(codexToml)) {
    try {
      const rawToml = await readFile(codexToml, "utf8");
      discovered.push(...parseCodexTomlMcpServers(rawToml));
    } catch {
      // Ignore
    }
  }

  // Deduplicate by normalized server name (keep first priority: claude -> cursor -> repo -> codex)
  const seenNames = new Set<string>();
  const deduped: WorkerMcpServerConfig[] = [];
  for (const srv of discovered) {
    const key = srv.name.trim().toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    deduped.push(srv);
  }
  return deduped;
}
