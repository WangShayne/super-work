import { dirname, join } from "node:path";
import { detectRepoDefaults, getAutonomyPresetPatch, inferAutonomyPreset, newId, normalizeAutonomyPreset, nowIso } from "@super-work/core";
import type { AutonomyPreset, RepoConfig } from "@super-work/core";
import {
  RepoImportError,
  browseLocalDirectories,
  cloneOrPullGitRemote,
  pickDirectoryWithOsDialog,
  redactGitSecrets,
  verifyGitRemote,
} from "@super-work/drivers";
import type { RemoteGitAuth } from "@super-work/drivers";
import type { ServerRouteContext } from "./context.ts";

function defaultParentDir(): string {
  return dirname(process.cwd());
}

function parseAuth(raw: unknown): RemoteGitAuth | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const a = raw as Record<string, unknown>;
  if (a.mode === "token") {
    return {
      mode: "token",
      username: typeof a.username === "string" ? a.username : undefined,
      token: typeof a.token === "string" ? a.token : "",
    };
  }
  if (a.mode === "ssh_key") {
    return { mode: "ssh_key", sshKeyPath: typeof a.sshKeyPath === "string" ? a.sshKeyPath : "" };
  }
  return { mode: "system" };
}

function authSecrets(auth: RemoteGitAuth | undefined): string[] {
  return auth?.mode === "token" ? [auth.token] : [];
}

export function registerRepoImportRoutes(ctx: ServerRouteContext): void {
  const { app, kernel, stateStore } = ctx;

  app.post("/api/repos/:id/push", async (c) => {
    try {
      return c.json(await kernel.pushRepoBaseBranch(c.req.param("id")));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, /not found/i.test(msg) ? 404 : 400);
    }
  });

  app.post("/api/repos/pick-directory", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { prompt?: unknown };
    const result = await pickDirectoryWithOsDialog(
      typeof body.prompt === "string" && body.prompt.trim() ? body.prompt : undefined,
    );
    return c.json({ ...result, defaultParentDir: defaultParentDir() });
  });

  app.get("/api/repos/browse-dirs", (c) => {
    try {
      const result = browseLocalDirectories(c.req.query("path") || defaultParentDir());
      return c.json({ ...result, defaultParentDir: defaultParentDir() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/repos/verify-remote", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { remoteUrl?: unknown; auth?: unknown };
    const auth = parseAuth(body.auth);
    if (typeof body.remoteUrl !== "string" || !body.remoteUrl.trim()) {
      return c.json({ error: "remoteUrl is required" }, 400);
    }
    try {
      const result = await verifyGitRemote({ remoteUrl: body.remoteUrl, auth });
      return c.json({
        ...result,
        suggestedTargetDir: join(defaultParentDir(), result.repoName),
      });
    } catch (err) {
      const status = err instanceof RepoImportError ? err.status : 400;
      const msg = redactGitSecrets(err instanceof Error ? err.message : String(err), authSecrets(auth));
      return c.json({ error: msg }, status as 400);
    }
  });

  app.post("/api/repos/clone-or-pull", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      remoteUrl?: unknown;
      auth?: unknown;
      targetDir?: unknown;
      branch?: unknown;
      name?: unknown;
      autonomyPreset?: unknown;
    };
    const auth = parseAuth(body.auth);
    if (typeof body.remoteUrl !== "string" || typeof body.targetDir !== "string") {
      return c.json({ error: "remoteUrl and targetDir are required" }, 400);
    }
    try {
      const result = await cloneOrPullGitRemote({
        remoteUrl: body.remoteUrl,
        auth,
        targetDir: body.targetDir,
        branch: typeof body.branch === "string" ? body.branch : undefined,
      });
      const detected = detectRepoDefaults(result.rootPath);
      const existing = (await stateStore.listRepos()).find((r) => r.rootPath === result.rootPath);
      const explicit = normalizeAutonomyPreset(body.autonomyPreset);
      const preset: AutonomyPreset = explicit ?? existing?.autonomyPreset ?? "smart";
      const pp = !existing || explicit ? getAutonomyPresetPatch(preset) : undefined;
      const ts = nowIso();
      const name =
        typeof body.name === "string" && body.name.trim()
          ? body.name.trim()
          : (existing?.name ?? result.rootPath.split(/[\\/]/).pop() ?? "repo");
      const repo: RepoConfig = {
        defaultTemplate: "standard",
        defaultTddMode: false,
        preferredImplementEngine: "claude",
        preferredReviewEngine: "codex",
        autoCleanupWorktree: true,
        verificationCommands: detected.verificationCommands,
        setupCommands: [],
        forbiddenPaths: [],
        defaultDeliveryChannel: "auto_pr_or_branch",
        mode: "observe",
        ...(existing ?? {}),
        ...(pp ?? {}),
        id: existing?.id ?? newId("repo"),
        name,
        rootPath: result.rootPath,
        baseBranch: result.baseBranch,
        githubRepo: result.githubRepo ?? existing?.githubRepo,
        autonomyPreset: preset,
        createdAt: existing?.createdAt ?? ts,
        updatedAt: ts,
      };
      await stateStore.upsertRepo(repo);
      const synced = (await kernel.syncRepoContract(repo.id).catch(() => repo)) ?? repo;
      return c.json({
        repo: { ...synced, autonomyPreset: inferAutonomyPreset(synced) },
        action: result.action,
        detected,
      });
    } catch (err) {
      const status = err instanceof RepoImportError ? err.status : 500;
      const msg = redactGitSecrets(err instanceof Error ? err.message : String(err), authSecrets(auth));
      return c.json({ error: msg }, status as 400);
    }
  });
}
