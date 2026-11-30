// v1.9.0 Rich Context & Empirical Model Leaderboard Routes.
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { normalizeSystemSetupConfig, type SystemSetupConfig } from "@super-work/core";
import {
  getContextUploadsDir,
  inferImageMimeType,
  resolveExternalContextLink,
  saveContextImageAttachment,
  searchRepoFiles,
} from "@super-work/drivers";
import type { ServerRouteContext } from "./context.ts";

function decodeBase64Payload(raw: string): Uint8Array {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(",");
  const b64 = trimmed.startsWith("data:") && commaIdx >= 0 ? trimmed.slice(commaIdx + 1) : trimmed;
  return new Uint8Array(Buffer.from(b64, "base64"));
}

export function registerContextRoutes(ctx: ServerRouteContext): void {
  const { app, kernel, stateStore, scanner } = ctx;

  // 1. Fast `@` repository file & directory fuzzy autocomplete
  app.get("/api/repos/:id/files", async (c) => {
    const id = c.req.param("id");
    const repo = await stateStore.getRepo(id);
    if (!repo) {
      return c.json({ error: "Repository not found" }, 404);
    }
    const query = c.req.query("q") ?? "";
    const limitRaw = Number(c.req.query("limit") ?? 24);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(60, Math.floor(limitRaw))) : 24;

    // Opportunistically warm 1 idle worktree for the active repo in the background
    if (kernel.workspace.warmWorkspace) {
      void kernel.workspace.warmWorkspace(repo).catch(() => {});
    }

    const files = await searchRepoFiles({
      rootRepoPath: repo.rootPath,
      query,
      forbiddenPaths: repo.forbiddenPaths,
      limit,
    });
    return c.json({ files });
  });

  // 2. Upload / paste / drag screenshot attachment (staged under <dataDir>/artifacts/context_uploads)
  app.post("/api/context/attachments", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      fileName?: unknown;
      mimeType?: unknown;
      dataBase64?: unknown;
    };
    const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
    if (!dataBase64.trim()) {
      return c.json({ error: "dataBase64 is required" }, 400);
    }

    try {
      const bytes = decodeBase64Payload(dataBase64);
      const attachment = await saveContextImageAttachment({
        dataDir: kernel.dataDir,
        fileName: typeof body.fileName === "string" ? body.fileName : undefined,
        mimeType: typeof body.mimeType === "string" ? body.mimeType : undefined,
        bytes,
      });
      return c.json({ attachment }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // 3. Stream staged screenshot thumbnail / preview safely by attachment id
  app.get("/api/context/attachments/:id", async (c) => {
    const rawId = c.req.param("id").trim();
    if (!/^img_[a-zA-Z0-9_-]+$/.test(rawId)) {
      return c.json({ error: "Invalid attachment id" }, 400);
    }
    const uploadsDir = resolve(getContextUploadsDir(kernel.dataDir));
    if (!existsSync(uploadsDir)) {
      return c.json({ error: "Attachment not found" }, 404);
    }
    const entries = await readdir(uploadsDir).catch(() => []);
    const matchedFile = entries.find((f) => f.startsWith(`${rawId}_`));
    if (!matchedFile) {
      return c.json({ error: "Attachment not found" }, 404);
    }
    const fullPath = resolve(join(uploadsDir, matchedFile));
    if (!fullPath.startsWith(`${uploadsDir}${sep}`)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    const bytes = await readFile(fullPath);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": inferImageMimeType(matchedFile),
        "Cache-Control": "private, max-age=86400",
      },
    });
  });

  // 4. Resolve GitHub Issue/PR or self-hosted/cloud GitLab Issue/MR URL into rich context card
  app.post("/api/context/resolve-link", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { url?: unknown };
    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url) {
      return c.json({ error: "url is required" }, 400);
    }
    try {
      const savedSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
      const link = await resolveExternalContextLink(url, {
        gitlabConnections: savedSetup?.gitlabConnections ?? [],
      });
      return c.json({ link });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // 5. Empirical Model & CLI Leaderboard (global or filtered by ?repoId=...)
  app.get("/api/setup/model-leaderboard", async (c) => {
    const repoId = c.req.query("repoId")?.trim() || undefined;
    const [savedSetup, lastScan] = await Promise.all([
      stateStore.getSystemSetting<SystemSetupConfig>("setup_config"),
      stateStore
        .getSystemSetting<import("@super-work/core").CliScanReport>("last_cli_scan")
        .then((s) => s ?? scanner.scanAll()),
    ]);
    const normalized = normalizeSystemSetupConfig(savedSetup, lastScan);
    const profiles = normalized.modelProfiles ?? [];
    const stats = stateStore.getModelEmpiricalStats
      ? await stateStore.getModelEmpiricalStats(profiles, repoId && repoId !== "__all__" ? repoId : undefined)
      : [];
    return c.json({
      repoId: repoId && repoId !== "__all__" ? repoId : null,
      stats,
    });
  });
}
