// v2.0.0 Dual-Worktree Full-Stack Linked Preview Runner (`Q3`)
// Spawns upstream API worktree on `$SUPER_WORK_UPSTREAM_PORT` and injects its live URL
// into the downstream frontend worktree preview environment.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  LinkedFullStackPreviewSession,
  PreviewProvider,
  PreviewSession,
  RepoConfig,
  Ticket,
  WorkspaceGroup,
  WorkspaceProvider,
} from "@super-work/core";
import { inferRepoFullStackRole, newId, nowIso } from "@super-work/core";
import { detectWorktreePreviewCommand } from "./preview-command-detector.ts";

async function inferBackendStartCommand(worktreePath: string, repo: RepoConfig): Promise<{
  command: string;
  frameworkHint?: string;
  autoDetected: boolean;
}> {
  const configured = repo.previewCommand?.trim() || repo.smokeCheck?.startCommand?.trim();
  if (configured) {
    return { command: configured, autoDetected: false };
  }

  const pkgPath = join(worktreePath, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
        main?: string;
      };
      const scripts = pkg.scripts ?? {};
      if (scripts.dev) return { command: "bun run dev", frameworkHint: "node-api", autoDetected: true };
      if (scripts.start) return { command: "bun run start", frameworkHint: "node-api", autoDetected: true };
      if (scripts.serve) return { command: "bun run serve", frameworkHint: "node-api", autoDetected: true };
      if (pkg.main && existsSync(join(worktreePath, pkg.main))) {
        return { command: `bun run ${pkg.main}`, frameworkHint: "bun-api", autoDetected: true };
      }
    } catch {
      // Fall through
    }
  }

  for (const candidate of ["src/index.ts", "src/server.ts", "server.ts", "index.ts", "server.js", "index.js"]) {
    if (existsSync(join(worktreePath, candidate))) {
      return { command: `bun run ${candidate}`, frameworkHint: "bun-api", autoDetected: true };
    }
  }

  const detected = await detectWorktreePreviewCommand(worktreePath, repo.rootPath);
  if (detected) {
    return { command: detected.command, frameworkHint: detected.frameworkHint, autoDetected: true };
  }

  throw new Error(
    `Cannot auto-detect start command for upstream repo '${repo.name}'. Configure previewCommand or smokeCheck.startCommand.`,
  );
}

export function buildInjectedDownstreamEnv(
  upstreamUrl: string,
  upstreamPort: number,
  customEnvMap?: Record<string, string>,
): Record<string, string> {
  const baseEnv: Record<string, string> = {
    SUPER_WORK_UPSTREAM_URL: upstreamUrl,
    SUPER_WORK_UPSTREAM_PORT: String(upstreamPort),
    VITE_API_URL: upstreamUrl,
    VITE_API_BASE_URL: upstreamUrl,
    NEXT_PUBLIC_API_URL: upstreamUrl,
    NUXT_PUBLIC_API_BASE: upstreamUrl,
    REACT_APP_API_URL: upstreamUrl,
    API_URL: upstreamUrl,
    BACKEND_URL: upstreamUrl,
  };

  if (customEnvMap) {
    for (const [k, rawTemplate] of Object.entries(customEnvMap)) {
      const cleanKey = k.trim();
      if (!cleanKey) continue;
      baseEnv[cleanKey] = String(rawTemplate)
        .replace(/\{\{\s*UPSTREAM_URL\s*\}\}/g, upstreamUrl)
        .replace(/\{\{\s*UPSTREAM_PORT\s*\}\}/g, String(upstreamPort))
        .replace(/\$SUPER_WORK_UPSTREAM_URL/g, upstreamUrl)
        .replace(/\$SUPER_WORK_UPSTREAM_PORT/g, String(upstreamPort));
    }
  }

  return baseEnv;
}

async function waitUntilPreviewListening(
  previewProvider: PreviewProvider,
  repoId: string,
  previewId: string,
  timeoutMs = 5_000,
): Promise<PreviewSession | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const list = await previewProvider.listPreviews(repoId);
    const cur = list.find((p) => p.id === previewId);
    if (!cur) return null;
    if (cur.status === "ready" || cur.status === "failed" || cur.status === "stopped") {
      return cur;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const finalList = await previewProvider.listPreviews(repoId);
  return finalList.find((p) => p.id === previewId) ?? null;
}

export async function startFullStackLinkedPreview(input: {
  barrierGroupId: string;
  tickets: Ticket[];
  repos: RepoConfig[];
  workspaceGroup?: WorkspaceGroup;
  previewProvider: PreviewProvider;
  workspace: WorkspaceProvider;
  ttlMinutes?: number;
}): Promise<LinkedFullStackPreviewSession> {
  const { barrierGroupId, tickets, repos, workspaceGroup, previewProvider, workspace, ttlMinutes } = input;
  const repoById = new Map(repos.map((r) => [r.id, r]));
  const siblings = tickets.filter(
    (t) => t.barrierGroupId === barrierGroupId && !t.isEpic && t.status !== "cancelled",
  );
  if (siblings.length < 2) {
    throw new Error(`Barrier group '${barrierGroupId}' needs at least 2 sibling tickets for linked full-stack preview.`);
  }

  const roleOf = (t: Ticket): string => {
    if (t.inlineMemory.crossRepoRole) return t.inlineMemory.crossRepoRole;
    const member = workspaceGroup?.members.find((m) => m.repoId === t.repoId);
    if (member) return member.role;
    const r = repoById.get(t.repoId);
    return r ? inferRepoFullStackRole(r) : "peer";
  };

  const upstreamTicket =
    siblings.find((t) => roleOf(t) === "upstream") ?? siblings[0]!;
  const downstreamTicket =
    siblings.find((t) => t.id !== upstreamTicket.id && roleOf(t) === "downstream") ??
    siblings.find((t) => t.id !== upstreamTicket.id)!;

  const upstreamRepo = repoById.get(upstreamTicket.repoId);
  const downstreamRepo = repoById.get(downstreamTicket.repoId);
  if (!upstreamRepo || !downstreamRepo) {
    throw new Error("Upstream or downstream repository configuration missing.");
  }

  // Ensure worktrees exist for both tickets (re-materialize from branch if worktree was not yet prepared)
  const ensureWt = async (t: Ticket, r: RepoConfig): Promise<string> => {
    if (t.worktreePath && existsSync(t.worktreePath)) return t.worktreePath;
    if (t.branchName) {
      const ws = await workspace.prepareWorkspace(t, r);
      return ws.worktreePath;
    }
    return r.rootPath;
  };

  const [upstreamWt, downstreamWt] = await Promise.all([
    ensureWt(upstreamTicket, upstreamRepo),
    ensureWt(downstreamTicket, downstreamRepo),
  ]);

  const upSpec = await inferBackendStartCommand(upstreamWt, upstreamRepo);
  let upstreamPreview = await previewProvider.startPreview({
    repoId: upstreamRepo.id,
    ticketId: upstreamTicket.id,
    label: `[Upstream API] ${upstreamRepo.name}`,
    worktreePath: upstreamWt,
    command: upSpec.command,
    autoDetectedCommand: upSpec.autoDetected,
    frameworkHint: upSpec.frameworkHint,
    ttlMinutes,
  });

  const waitedUp = await waitUntilPreviewListening(
    previewProvider,
    upstreamRepo.id,
    upstreamPreview.id,
    4_500,
  );
  if (waitedUp) upstreamPreview = waitedUp;

  const downMember = workspaceGroup?.members.find((m) => m.repoId === downstreamRepo.id);
  const injectedEnv = buildInjectedDownstreamEnv(
    upstreamPreview.url,
    upstreamPreview.port,
    downMember?.envMap,
  );

  const downConfigured =
    downstreamRepo.previewCommand?.trim() || downstreamRepo.smokeCheck?.startCommand?.trim();
  const downAuto = downConfigured
    ? null
    : await detectWorktreePreviewCommand(downstreamWt, downstreamRepo.rootPath);
  const downCmd = downConfigured || downAuto?.command;
  if (!downCmd) {
    throw new Error(
      `Cannot auto-detect preview command for downstream repo '${downstreamRepo.name}'.`,
    );
  }

  let downstreamPreview = await previewProvider.startPreview({
    repoId: downstreamRepo.id,
    ticketId: downstreamTicket.id,
    label: `[Full-Stack UI] ${downstreamRepo.name} -> :${upstreamPreview.port}`,
    worktreePath: downstreamWt,
    command: downCmd,
    autoDetectedCommand: Boolean(downAuto),
    frameworkHint: downAuto?.frameworkHint,
    ttlMinutes,
    extraEnv: injectedEnv,
    linkedUpstreamPort: upstreamPreview.port,
    linkedUpstreamTicketId: upstreamTicket.id,
  });

  const waitedDown = await waitUntilPreviewListening(
    previewProvider,
    downstreamRepo.id,
    downstreamPreview.id,
    4_500,
  );
  if (waitedDown) downstreamPreview = waitedDown;

  return {
    id: newId("fsp"),
    barrierGroupId,
    upstreamTicketId: upstreamTicket.id,
    downstreamTicketId: downstreamTicket.id,
    upstreamPreview,
    downstreamPreview,
    injectedEnv,
    startedAt: nowIso(),
  };
}
