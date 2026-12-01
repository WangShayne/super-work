// v2.0.0 Pure Cross-Repo Full-Stack Orchestrator — browser-safe, zero runtime driver dependencies.

import { normalizeScopePattern } from "./mandate.ts";
import type {
  CompanionPrLink,
  CrossRepoContractDriftReport,
  CrossRepoContractSpec,
  CrossRepoEndpointContract,
  CrossRepoEndpointMethod,
  EpicSubtaskSpec,
  PipelineTemplateId,
  RepoConfig,
  RequirementIntakePlan,
  WorkspaceGroup,
  WorkspaceGroupMemberRole,
} from "./types.ts";
import { newId, nowIso } from "./utils.ts";

export const ALL_PROJECTS_SCOPE_ID = "__all__";

export interface ParsedCrossRepoMention {
  raw: string;
  repoId: string;
  repoName: string;
  pathPattern: string;
}

/**
 * Parses `@repoName:path/to/file` or `@repoName/src/...` mentions against registered repositories.
 */
export function parseCrossRepoMentions(
  text: string,
  repos: RepoConfig[],
): ParsedCrossRepoMention[] {
  if (!text || repos.length === 0) return [];
  const bySlug = new Map<string, RepoConfig>();
  for (const r of repos) {
    bySlug.set(r.id.toLowerCase(), r);
    bySlug.set(r.name.toLowerCase(), r);
  }

  const found: ParsedCrossRepoMention[] = [];
  const seen = new Set<string>();

  // Form 1: `@repoName:path/to/file` (explicit cross-repo colon delimiter)
  const colonRe = /(?:^|[\s([{"'`])@([a-zA-Z0-9_.-]+):([a-zA-Z0-9_./*-]+)(?=$|[\s)\]}"'`,.;:!?])/g;
  for (const m of text.matchAll(colonRe)) {
    const repoKey = (m[1] ?? "").trim().toLowerCase();
    const rawPath = (m[2] ?? "").replace(/[),.;:\]]+$/, "").trim();
    const repo = bySlug.get(repoKey);
    if (!repo || !rawPath) continue;
    const cleaned = rawPath.endsWith("/") ? `${rawPath.replace(/\/+$/, "")}/**` : rawPath;
    const pathPattern = normalizeScopePattern(cleaned);
    const dedupe = `${repo.id}:${pathPattern}`;
    if (!seen.has(dedupe)) {
      seen.add(dedupe);
      found.push({ raw: m[0]!.trim(), repoId: repo.id, repoName: repo.name, pathPattern });
    }
  }

  // Form 2: `@repoName/subpath` when first segment matches a registered repo name
  const slashRe = /(?:^|[\s([{"'`])@([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_./*-]+)(?=$|[\s)\]}"'`,.;:!?])/g;
  for (const m of text.matchAll(slashRe)) {
    const repoKey = (m[1] ?? "").trim().toLowerCase();
    const rawPath = (m[2] ?? "").replace(/[),.;:\]]+$/, "").trim();
    const repo = bySlug.get(repoKey);
    if (!repo || !rawPath) continue;
    const cleaned = rawPath.endsWith("/") ? `${rawPath.replace(/\/+$/, "")}/**` : rawPath;
    const pathPattern = normalizeScopePattern(cleaned);
    const dedupe = `${repo.id}:${pathPattern}`;
    if (!seen.has(dedupe)) {
      seen.add(dedupe);
      found.push({ raw: m[0]!.trim(), repoId: repo.id, repoName: repo.name, pathPattern });
    }
  }

  return found;
}

/** Infers whether a repo looks like upstream (API/service), shared_lib (SDK/pkg), or downstream (UI/web). */
export function inferRepoFullStackRole(repo: RepoConfig): WorkspaceGroupMemberRole {
  const hay = `${repo.name} ${repo.rootPath} ${(repo.verificationCommands ?? []).join(" ")} ${repo.previewCommand ?? ""}`.toLowerCase();
  if (/\b(sdk|shared|common|proto|schema|types|contracts)\b/.test(hay)) {
    return "shared_lib";
  }
  if (
    repo.previewCommand ||
    /\b(web|frontend|front|ui|admin|portal|client|app-web|mobile|next|nuxt|vite|vue|react)\b/.test(hay)
  ) {
    return "downstream";
  }
  if (/\b(api|server|backend|service|gateway|worker|core|svc)\b/.test(hay)) {
    return "upstream";
  }
  return "peer";
}

export interface ResolvedCrossRepoTarget {
  repo: RepoConfig;
  role: WorkspaceGroupMemberRole;
  allowedPaths: string[];
  envMap?: Record<string, string>;
}

/**
 * Resolves involved repositories when dispatching from `ALL_PROJECTS` (`__all__`) or a `WorkspaceGroup`.
 */
export function detectCrossRepoTargets(input: {
  requirement: string;
  repos: RepoConfig[];
  workspaceGroup?: WorkspaceGroup;
  fallbackPrimaryRepo?: RepoConfig;
}): ResolvedCrossRepoTarget[] {
  const { requirement, repos, workspaceGroup, fallbackPrimaryRepo } = input;
  if (repos.length === 0) return [];

  const mentions = parseCrossRepoMentions(requirement, repos);
  const pathsByRepo = new Map<string, Set<string>>();
  for (const m of mentions) {
    if (!pathsByRepo.has(m.repoId)) pathsByRepo.set(m.repoId, new Set());
    pathsByRepo.get(m.repoId)!.add(m.pathPattern);
  }

  // Case 1: Explicit WorkspaceGroup selected
  if (workspaceGroup && workspaceGroup.members.length > 0) {
    const repoById = new Map(repos.map((r) => [r.id, r]));
    const resolved: ResolvedCrossRepoTarget[] = [];
    for (const member of workspaceGroup.members) {
      const repo = repoById.get(member.repoId);
      if (!repo) continue;
      const explicitPaths = pathsByRepo.get(repo.id);
      resolved.push({
        repo,
        role: member.role,
        allowedPaths: explicitPaths && explicitPaths.size > 0 ? Array.from(explicitPaths) : ["**"],
        envMap: member.envMap,
      });
    }
    if (resolved.length > 0) return resolved;
  }

  // Case 2: Smart detection across `ALL_PROJECTS`
  const lowerReq = requirement.toLowerCase();
  const matchedIds = new Set<string>(pathsByRepo.keys());

  for (const repo of repos) {
    const nameLower = repo.name.toLowerCase();
    if (nameLower.length >= 2 && lowerReq.includes(nameLower)) {
      matchedIds.add(repo.id);
    }
  }

  const mentionsBackend =
    /\b(api|endpoint|backend|server|database|db|schema|dto|route|handler|service)\b|后端|接口|服务端|数据库|路由/.test(
      lowerReq,
    );
  const mentionsFrontend =
    /\b(frontend|web|ui|page|button|modal|form|table|view|component|dashboard)\b|前端|页面|界面|按钮|弹窗|表单|组件/.test(
      lowerReq,
    );
  const mentionsShared = /\b(sdk|shared|common|package|types)\b|共享包|公共库|类型包/.test(lowerReq);

  if (matchedIds.size < 2 && (mentionsBackend || mentionsFrontend || mentionsShared)) {
    for (const repo of repos) {
      const role = inferRepoFullStackRole(repo);
      if (mentionsShared && role === "shared_lib") matchedIds.add(repo.id);
      if (mentionsBackend && role === "upstream") matchedIds.add(repo.id);
      if (mentionsFrontend && role === "downstream") matchedIds.add(repo.id);
    }
  }

  // If user still only matched 0 repos, fall back to primary or all (up to 3) if full-stack keywords exist
  if (matchedIds.size === 0) {
    if (mentionsBackend && mentionsFrontend && repos.length >= 2) {
      for (const r of repos.slice(0, 3)) matchedIds.add(r.id);
    } else if (fallbackPrimaryRepo) {
      matchedIds.add(fallbackPrimaryRepo.id);
    } else {
      matchedIds.add(repos[0]!.id);
    }
  }

  return repos
    .filter((r) => matchedIds.has(r.id))
    .map((repo) => {
      const explicitPaths = pathsByRepo.get(repo.id);
      return {
        repo,
        role: inferRepoFullStackRole(repo),
        allowedPaths: explicitPaths && explicitPaths.size > 0 ? Array.from(explicitPaths) : ["**"],
      };
    });
}

/** Extracts explicit HTTP/RPC/symbol contracts mentioned in requirement prose, or synthesizes clean defaults. */
export function extractContractsFromRequirement(requirement: string): CrossRepoEndpointContract[] {
  const endpoints: CrossRepoEndpointContract[] = [];
  const seen = new Set<string>();

  const httpRe = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[a-zA-Z0-9_./:-]+)/gi;
  for (const m of requirement.matchAll(httpRe)) {
    const method = m[1]!.toUpperCase() as CrossRepoEndpointMethod;
    const path = m[2]!.replace(/[),.;:\]]+$/, "");
    const key = `${method}:${path}`;
    if (!seen.has(key)) {
      seen.add(key);
      endpoints.push({
        method,
        pathOrSymbol: path,
        statusCodes: method === "POST" ? [200, 201, 400] : [200, 400, 404],
      });
    }
  }

  const bareApiRe = /(?:^|[\s`"'([])(\/api\/[a-zA-Z0-9_./:-]+)/g;
  for (const m of requirement.matchAll(bareApiRe)) {
    const path = m[1]!.replace(/[),.;:\]`"']+$/, "");
    if ([...seen].some((k) => k.endsWith(`:${path}`))) continue;
    const method: CrossRepoEndpointMethod =
      /\b(create|add|submit|save|update)\b|新增|创建|提交|保存/.test(requirement.toLowerCase())
        ? "POST"
        : "GET";
    seen.add(`${method}:${path}`);
    endpoints.push({
      method,
      pathOrSymbol: path,
      statusCodes: [200],
    });
  }

  const exportRe = /\bexport\s+(?:interface|type|function|const|class)\s+([A-Za-z0-9_]+)/g;
  for (const m of requirement.matchAll(exportRe)) {
    const sym = m[1]!;
    const key = `EXPORT:${sym}`;
    if (!seen.has(key)) {
      seen.add(key);
      endpoints.push({ method: "EXPORT", pathOrSymbol: sym });
    }
  }

  return endpoints;
}

/**
 * Synthesizes a `CrossRepoContractSpec` and builds a Cross-Repo `RequirementIntakePlan`.
 * - HTTP/RPC upstream+downstream pairs run in **Contract-First Parallel** (`dependsOnKeys: []` between API & Web!).
 * - Compile-time `shared_lib` dependencies run **Sequentially** (`downstream/upstream dependsOn shared_lib`).
 */
export function buildCrossRepoIntakePlan(input: {
  title: string;
  requirement: string;
  targets: ResolvedCrossRepoTarget[];
  defaultTemplate: PipelineTemplateId;
  workspaceGroup?: WorkspaceGroup;
}): RequirementIntakePlan {
  const { title, requirement, targets, defaultTemplate, workspaceGroup } = input;
  const hasSharedLib = targets.some((t) => t.role === "shared_lib");
  const upstream =
    targets.find((t) => t.role === "upstream") ??
    targets.find((t) => t.role === "shared_lib") ??
    targets[0]!;
  const downstreams = targets.filter((t) => t.repo.id !== upstream.repo.id);

  const executionStrategy = hasSharedLib
    ? "compile_time_sequential"
    : "contract_first_parallel";

  const endpoints = extractContractsFromRequirement(requirement);
  const contractSpec: CrossRepoContractSpec = {
    id: newId("crc"),
    summary: `Cross-repo contract handshake across ${targets.map((t) => t.repo.name).join(" + ")} (${executionStrategy === "contract_first_parallel" ? "Contract-First Parallel" : "Compile-Time Sequential"})`,
    executionStrategy,
    upstreamRepoId: upstream.repo.id,
    downstreamRepoIds: downstreams.map((d) => d.repo.id),
    endpoints,
    sharedNotes: workspaceGroup
      ? `Workspace Group: ${workspaceGroup.name}`
      : undefined,
    createdAt: nowIso(),
  };

  // Sort targets so shared_lib -> upstream -> peer -> downstream
  const roleWeight: Record<WorkspaceGroupMemberRole, number> = {
    shared_lib: 0,
    upstream: 1,
    peer: 2,
    downstream: 3,
  };
  const sortedTargets = [...targets].sort((a, b) => roleWeight[a.role] - roleWeight[b.role]);
  const sharedLibKeys: string[] = [];

  const subtasks: EpicSubtaskSpec[] = sortedTargets.map((target, idx) => {
    const key = `${target.repo.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${idx + 1}`;
    if (target.role === "shared_lib") {
      sharedLibKeys.push(key);
    }
    const dependsOnKeys =
      target.role !== "shared_lib" && sharedLibKeys.length > 0 ? [...sharedLibKeys] : [];
    const roleLabel =
      target.role === "shared_lib"
        ? "Shared SDK"
        : target.role === "upstream"
          ? "Upstream API"
          : target.role === "downstream"
            ? "Downstream Client"
            : "Peer Repo";
    const contractBlock = formatCrossRepoContractPromptBlock(contractSpec, target.role);

    return {
      key,
      repoId: target.repo.id,
      title: `[${target.repo.name}] ${title}`,
      description: `${requirement.trim()}\n\n${contractBlock}`,
      template: defaultTemplate === "standard" ? "lean" : defaultTemplate,
      allowedPaths: target.allowedPaths,
      dependsOnKeys,
      acceptanceCriteria: [
        `Implement ${roleLabel} changes in ${target.repo.name} strictly adhering to the shared Cross-Repo Contract`,
        ...(target.repo.verificationCommands ?? []).slice(0, 2).map((c) => `Pass gate: \`${c}\``),
      ],
    };
  });

  return {
    route: "epic_dag",
    confidence: 0.94,
    rationale:
      executionStrategy === "contract_first_parallel"
        ? `Cross-repo full-stack task across ${targets.length} repos (${targets.map((t) => t.repo.name).join(", ")}) using Contract-First Parallel execution + automatic drift reconciliation.`
        : `Cross-repo task across ${targets.length} repos with compile-time Shared SDK dependency serialized before consumers.`,
    title,
    summary: contractSpec.summary,
    crossRepoContract: contractSpec,
    epicPlan: {
      epicTitle: title,
      summary: contractSpec.summary,
      subtasks,
      epicDeliveryMode: "per_subtask",
      releaseBarrier: true,
    },
  };
}

export function formatCrossRepoContractPromptBlock(
  contract: CrossRepoContractSpec,
  role?: WorkspaceGroupMemberRole,
): string {
  const lines: string[] = [
    "[CROSS-REPO CONTRACT HANDSHAKE]",
    `Strategy: ${contract.executionStrategy}`,
    `Your Role: ${role ?? "peer"}`,
  ];
  if (contract.endpoints.length > 0) {
    lines.push("Locked Interface Endpoints / Symbols (DO NOT rename paths/fields unilaterally):");
    for (const ep of contract.endpoints) {
      const codes = ep.statusCodes?.length ? ` (HTTP ${ep.statusCodes.join("/")})` : "";
      lines.push(`- ${ep.method} ${ep.pathOrSymbol}${codes}`);
      if (ep.requestSchema) lines.push(`  Request: ${ep.requestSchema}`);
      if (ep.responseSchema) lines.push(`  Response: ${ep.responseSchema}`);
    }
  } else {
    lines.push(
      "Maintain backward-compatible JSON field names, status codes, and TypeScript DTO shapes across upstream & downstream repos.",
    );
  }
  return lines.join("\n");
}

/**
 * Deterministically scans unified Git diff `+` lines from an upstream repository
 * to discover actual added/changed HTTP routes (Hono/Express/Fastify/Next/Spring/FastAPI/Go)
 * and exported TypeScript symbols.
 */
export function extractActualContractsFromDiff(diffText: string): CrossRepoEndpointContract[] {
  if (!diffText) return [];
  const discovered: CrossRepoEndpointContract[] = [];
  const seen = new Set<string>();

  const addedLines = diffText
    .split(/\r?\n/)
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1));

  for (const line of addedLines) {
    // Hono / Express / Fastify / Koa: app.post("/api/...", ...) or router.get('/api/...', ...)
    const routeRe = /\.\s*(get|post|put|patch|delete)\s*\(\s*["'`]([^"'`]+)["'`]/gi;
    for (const m of line.matchAll(routeRe)) {
      const method = m[1]!.toUpperCase() as CrossRepoEndpointMethod;
      const path = m[2]!.trim();
      if (!path.startsWith("/")) continue;
      const key = `${method}:${path}`;
      if (!seen.has(key)) {
        seen.add(key);
        discovered.push({ method, pathOrSymbol: path });
      }
    }

    // FastAPI / Flask / Spring annotations: @app.post("/api/...") or @PostMapping("/api/...")
    const decoRe = /@(?:app|router)\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']/gi;
    for (const m of line.matchAll(decoRe)) {
      const method = m[1]!.toUpperCase() as CrossRepoEndpointMethod;
      const path = m[2]!.trim();
      const key = `${method}:${path}`;
      if (!seen.has(key)) {
        seen.add(key);
        discovered.push({ method, pathOrSymbol: path });
      }
    }

    // Exported TypeScript interfaces / types / functions
    const expRe = /^\s*export\s+(?:interface|type|function|class)\s+([A-Za-z0-9_]+)/;
    const expMatch = expRe.exec(line);
    if (expMatch?.[1]) {
      const sym = expMatch[1];
      const key = `EXPORT:${sym}`;
      if (!seen.has(key)) {
        seen.add(key);
        discovered.push({ method: "EXPORT", pathOrSymbol: sym });
      }
    }
  }

  return discovered;
}

/**
 * Compares the planned `CrossRepoContractSpec` against actual routes/exports added in the upstream diff.
 * Flags drift when planned HTTP routes are missing from the diff AND alternative routes were introduced,
 * or when upstream introduced unexpected `/api/*` endpoints that downstream needs to align with.
 */
export function evaluateCrossRepoContractDrift(input: {
  contract: CrossRepoContractSpec;
  upstreamTicketId: string;
  upstreamDiffText: string;
}): CrossRepoContractDriftReport {
  const { contract, upstreamTicketId, upstreamDiffText } = input;
  const discovered = extractActualContractsFromDiff(upstreamDiffText);
  const discoveredHttp = discovered.filter((d) => d.method !== "EXPORT");
  const plannedHttp = contract.endpoints.filter((e) => e.method !== "EXPORT");

  const discoveredKeys = new Set(
    discovered.map((d) => `${d.method}:${d.pathOrSymbol.toLowerCase()}`),
  );
  const plannedKeys = new Set(
    contract.endpoints.map((e) => `${e.method}:${e.pathOrSymbol.toLowerCase()}`),
  );

  const missingEndpoints: string[] = [];
  for (const planned of plannedHttp) {
    const exactKey = `${planned.method}:${planned.pathOrSymbol.toLowerCase()}`;
    const samePathAnyMethod = discoveredHttp.some(
      (d) => d.pathOrSymbol.toLowerCase() === planned.pathOrSymbol.toLowerCase(),
    );
    if (!discoveredKeys.has(exactKey) && !samePathAnyMethod && discoveredHttp.length > 0) {
      missingEndpoints.push(`${planned.method} ${planned.pathOrSymbol}`);
    }
  }

  const unexpectedEndpoints = discoveredHttp.filter(
    (d) => !plannedKeys.has(`${d.method}:${d.pathOrSymbol.toLowerCase()}`),
  );

  const drifted =
    missingEndpoints.length > 0 ||
    (plannedHttp.length === 0 && unexpectedEndpoints.length > 0) ||
    (plannedHttp.length > 0 && unexpectedEndpoints.length > 0 && missingEndpoints.length > 0);

  let reconcilePrompt: string | undefined;
  if (drifted) {
    const actualList = discovered
      .map((d) => `- ${d.method} ${d.pathOrSymbol}`)
      .join("\n");
    const missingLine =
      missingEndpoints.length > 0
        ? `Planned endpoints replaced/renamed upstream: ${missingEndpoints.join(", ")}\n`
        : "";
    reconcilePrompt =
      `[CROSS-REPO CONTRACT DRIFT RECONCILIATION]\n` +
      `Upstream ticket (${upstreamTicketId}) finalized its implementation and verified gates with updated contract endpoints:\n` +
      `${missingLine}` +
      `Actual Upstream Endpoints / Exports:\n${actualList || "(none)"}\n` +
      `Verify and update your downstream API calls / DTO fields so they match the exact upstream routes above, then pass checks.`;
  }

  return {
    checkedAt: nowIso(),
    upstreamTicketId,
    drifted,
    discoveredEndpoints: discovered,
    missingEndpoints,
    unexpectedEndpoints,
    reconcilePrompt,
  };
}

/** Renders the Companion Cross-Repo PR/MR markdown block appended to PR/MR descriptions. */
export function buildCompanionPrMarkdown(
  links: CompanionPrLink[],
  currentTicketId: string,
): string {
  if (links.length <= 1) return "";
  const sorted = [...links].sort((a, b) => a.mergeOrder - b.mergeOrder);
  const lines = [
    "### Companion Cross-Repo Changes (Recommended Merge Order)",
    ...sorted.map((item, idx) => {
      const marker = item.ticketId === currentTicketId ? " **(this PR/MR)**" : "";
      const ref = item.prUrl
        ? `[#${item.prNumber ?? "PR"}](${item.prUrl})`
        : item.branchName
          ? `\`${item.branchName}\``
          : item.ticketId;
      const roleTag = item.role ? ` · _${item.role}_` : "";
      return `${idx + 1}. **${item.repoName}**${roleTag}: ${ref}${marker}`;
    }),
  ];
  return lines.join("\n");
}
