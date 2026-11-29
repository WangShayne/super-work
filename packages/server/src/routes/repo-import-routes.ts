import { dirname, join } from "node:path";
import { detectRepoDefaults, getAutonomyPresetPatch, inferAutonomyPreset, newId, normalizeAutonomyPreset, nowIso } from "@super-work/core";
import type { AutonomyPreset, RepoConfig, SystemSetupConfig } from "@super-work/core";
import {
  RepoImportError,
  browseLocalDirectories,
  cloneOrPullGitRemote,
  extractGitlabRemote,
  matchGitlabConnectionForUrl,
  normalizeGitlabHostUrl,
  pickDirectoryWithOsDialog,
  redactGitSecrets,
  verifyGitRemote,
} from "@super-work/drivers";
import type { RemoteGitAuth } from "@super-work/drivers";
import type { ServerRouteContext } from "./context.ts";
import { mergeGitlabConnections } from "./setup-worker-helpers.ts";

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
    const body = (await c.req.json().catch(() => ({}))) as {
      remoteUrl?: unknown;
      auth?: unknown;
      insecureTls?: unknown;
    };
    const rawAuth = parseAuth(body.auth);
    if (typeof body.remoteUrl !== "string" || !body.remoteUrl.trim()) {
      return c.json({ error: "remoteUrl is required" }, 400);
    }
    const savedSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    const gitlabConnections = savedSetup?.gitlabConnections ?? [];
    const knownGitlabHostUrls = gitlabConnections.map((g) => g.hostUrl);
    const matchedGitlab = matchGitlabConnectionForUrl(body.remoteUrl.trim(), gitlabConnections);
    const effectiveAuth: RemoteGitAuth | undefined =
      (!rawAuth || rawAuth.mode === "system") && matchedGitlab?.accessToken?.trim()
        ? { mode: "token", username: "oauth2", token: matchedGitlab.accessToken.trim() }
        : rawAuth;
    const effectiveInsecureTls =
      body.insecureTls === true || Boolean(matchedGitlab?.insecureTls);
    try {
      const result = await verifyGitRemote({
        remoteUrl: body.remoteUrl,
        auth: effectiveAuth,
        insecureTls: effectiveInsecureTls,
        knownGitlabHostUrls,
      });
      return c.json({
        ...result,
        matchedGitlabConnectionName: matchedGitlab?.name,
        suggestedTargetDir: join(defaultParentDir(), result.repoName),
      });
    } catch (err) {
      const status = err instanceof RepoImportError ? err.status : 400;
      const msg = redactGitSecrets(
        err instanceof Error ? err.message : String(err),
        authSecrets(effectiveAuth),
      );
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
      insecureTls?: unknown;
      saveGitlabConnection?: unknown;
    };
    const rawAuth = parseAuth(body.auth);
    if (typeof body.remoteUrl !== "string" || typeof body.targetDir !== "string") {
      return c.json({ error: "remoteUrl and targetDir are required" }, 400);
    }
    const savedSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    let gitlabConnections = savedSetup?.gitlabConnections ?? [];
    const knownGitlabHostUrls = gitlabConnections.map((g) => g.hostUrl);
    const matchedGitlab = matchGitlabConnectionForUrl(body.remoteUrl.trim(), gitlabConnections);
    const effectiveAuth: RemoteGitAuth | undefined =
      (!rawAuth || rawAuth.mode === "system") && matchedGitlab?.accessToken?.trim()
        ? { mode: "token", username: "oauth2", token: matchedGitlab.accessToken.trim() }
        : rawAuth;
    const effectiveInsecureTls =
      body.insecureTls === true || Boolean(matchedGitlab?.insecureTls);
    try {
      const result = await cloneOrPullGitRemote({
        remoteUrl: body.remoteUrl,
        auth: effectiveAuth,
        targetDir: body.targetDir,
        branch: typeof body.branch === "string" ? body.branch : undefined,
        insecureTls: effectiveInsecureTls,
        knownGitlabHostUrls,
      });

      // Optionally persist this private GitLab host + PAT into shared SystemSetupConfig connections
      if (body.saveGitlabConnection === true && rawAuth?.mode === "token" && rawAuth.token.trim()) {
        let hostUrl = result.gitlabHostUrl;
        if (!hostUrl && /^https?:\/\//i.test(body.remoteUrl.trim())) {
          try {
            const u = new URL(body.remoteUrl.trim());
            hostUrl = normalizeGitlabHostUrl(`${u.protocol}//${u.host}`);
          } catch {
            // Ignore
          }
        }
        if (hostUrl) {
          gitlabConnections = mergeGitlabConnections(gitlabConnections, [
            {
              hostUrl,
              accessToken: rawAuth.token.trim(),
              insecureTls: Boolean(body.insecureTls),
              enabled: true,
            },
          ]);
          if (savedSetup) {
            await stateStore.setSystemSetting("setup_config", {
              ...savedSetup,
              gitlabConnections,
              updatedAt: nowIso(),
            });
          }
        }
      }
      const reExtracted =
        !result.gitlabProjectPath && gitlabConnections.length > 0
          ? extractGitlabRemote(
              body.remoteUrl.trim(),
              gitlabConnections.map((g) => g.hostUrl),
            )
          : undefined;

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
        gitlabProjectPath:
          result.gitlabProjectPath ?? reExtracted?.projectPath ?? existing?.gitlabProjectPath,
        gitlabHostUrl:
          result.gitlabHostUrl ?? reExtracted?.hostUrl ?? existing?.gitlabHostUrl,
        autonomyPreset: preset,
        createdAt: existing?.createdAt ?? ts,
        updatedAt: ts,
      };
      await stateStore.upsertRepo(repo);
      const synced = (await kernel.syncRepoContract(repo.id).catch(() => repo)) ?? repo;
      const outRepo = { ...synced, autonomyPreset: inferAutonomyPreset(synced) };
      kernel.notifyRepoUpdated?.(outRepo);
      return c.json({
        repo: outRepo,
        action: result.action,
        detected,
      });
    } catch (err) {
      const status = err instanceof RepoImportError ? err.status : 500;
      const msg = redactGitSecrets(
        err instanceof Error ? err.message : String(err),
        authSecrets(effectiveAuth),
      );
      return c.json({ error: msg }, status as 400);
    }
  });
}
