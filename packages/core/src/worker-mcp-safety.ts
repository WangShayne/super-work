// v1.9.5 Pure read-only safety filter & secret redaction for Worker MCP servers.
import type {
  PublicWorkerMcpServer,
  RepoConfig,
  StageKind,
  WorkerMcpServerConfig,
} from "./types.ts";

const MUTATION_TOOL_TOKEN_RE =
  /(?:^|[_.-])(?:create|update|delete|remove|drop|insert|upsert|write|overwrite|edit|patch|put|post|push|merge|rebase|commit|tag|release|send|publish|deploy|exec|execute|run|spawn|kill|terminate|approve|reject|close|reopen|comment|reply|upload|mutate|modify|set|reset|grant|revoke|install|uninstall|archive)(?:$|[_.-])/i;

const DESTRUCTIVE_DESC_RE =
  /\b(?:deletes?|overwrites?|modifies|mutates|pushes|publishes|executes\s+arbitrary|drops\s+table|sends\s+message)\b/i;

export function isReadOnlyMcpTool(tool: {
  name: string;
  description?: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}): boolean {
  if (tool.annotations?.destructiveHint === true) {
    return false;
  }
  if (tool.annotations?.readOnlyHint === true) {
    return true;
  }
  const cleanName = tool.name.trim();
  if (!cleanName) return false;
  if (MUTATION_TOOL_TOKEN_RE.test(cleanName)) {
    return false;
  }
  if (tool.description && DESTRUCTIVE_DESC_RE.test(tool.description)) {
    return false;
  }
  return true;
}

export function shouldFilterMcpToolForStage(
  server: Pick<WorkerMcpServerConfig, "readOnlyFilter">,
  stage: StageKind,
  tool: {
    name: string;
    description?: string;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  },
): boolean {
  // Plan and Review stages are ALWAYS strictly read-only; Implement/SpecTest also enforce readOnlyFilter by default.
  if (stage === "plan" || stage === "review" || server.readOnlyFilter !== false) {
    return isReadOnlyMcpTool(tool);
  }
  return true;
}

export function toPublicWorkerMcpServer(srv: WorkerMcpServerConfig): PublicWorkerMcpServer {
  const envKeys = Object.keys(srv.env ?? {}).filter(Boolean);
  const headerKeys = Object.keys(srv.headers ?? {}).filter(Boolean);
  const { env: _env, headers: _headers, ...rest } = srv;
  return {
    ...rest,
    readOnlyFilter: srv.readOnlyFilter !== false,
    envKeys,
    headerKeys,
    hasSecrets: envKeys.length > 0 || headerKeys.length > 0,
  };
}

export function filterMcpServersForRepo(
  servers: WorkerMcpServerConfig[] | undefined,
  repo: RepoConfig,
): WorkerMcpServerConfig[] {
  if (repo.mcpEnabled === false || !servers || servers.length === 0) {
    return [];
  }
  const repoAllowSet =
    repo.enabledMcpServerIds && repo.enabledMcpServerIds.length > 0
      ? new Set(repo.enabledMcpServerIds)
      : null;

  return servers.filter((srv) => {
    if (!srv.enabled) return false;
    // Never bridge super-work's own orchestration MCP back into an inner worker (prevents recursive dispatch loops)
    if (srv.name.trim().toLowerCase() === "super-work") return false;
    if (repoAllowSet && !repoAllowSet.has(srv.id)) return false;
    if (srv.repoIds && srv.repoIds.length > 0 && !srv.repoIds.includes(repo.id)) {
      return false;
    }
    return true;
  });
}

export function sanitizeMcpToolSegment(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36) || "mcp";
}
