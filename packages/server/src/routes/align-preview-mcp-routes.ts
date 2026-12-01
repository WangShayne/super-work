// Routes: Interactive Align Studio, Live Preview Visual Diff & Red-Box Rework, Skills & Read-Only MCP Bridge.
import {
  isReadOnlyMcpTool,
  newId,
  normalizeSystemSetupConfig,
  nowIso,
  toPublicWorkerMcpServer,
  type AlignedDecisionItem,
  type CliScanReport,
  type SystemSetupConfig,
  type WorkerMcpServerConfig,
} from "@super-work/core";
import {
  captureTicketBeforeAfterVisualDiff,
  discoverAvailableSkills,
  enrichAttachmentsWithVisionDigest,
  listServerMcpTools,
  saveContextImageAttachment,
  scanLocalMcpClientConfigs,
  type UrlScreenshotCaptureFn,
} from "@super-work/drivers";
import type { ServerRouteContext } from "./context.ts";

function decodeBase64Bytes(raw: string): Uint8Array {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(",");
  const b64 = trimmed.startsWith("data:") && commaIdx >= 0 ? trimmed.slice(commaIdx + 1) : trimmed;
  return new Uint8Array(Buffer.from(b64, "base64"));
}

export function registerAlignPreviewMcpRoutes(
  ctx: ServerRouteContext,
  options?: {
    captureScreenshot?: UrlScreenshotCaptureFn;
    globalSkillsDir?: string;
    mcpHomeDir?: string;
  },
): void {
  const { app, kernel, stateStore, artifactStore, scanner } = ctx;

  // --- Module 1: Progressive Interactive Spec Alignment (POST /api/specs/align) ---
  app.post("/api/specs/align", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      repoId?: string;
      requirement?: string;
      title?: string;
      round?: number;
      priorDecisions?: AlignedDecisionItem[];
      requestDeeperRound?: boolean;
      mentionedPaths?: string[];
    };
    if (!body.repoId || !body.requirement?.trim()) {
      return c.json({ error: "repoId and requirement are required" }, 400);
    }
    try {
      const alignment = await kernel.alignSpec({
        repoId: body.repoId,
        requirement: body.requirement.trim(),
        title: body.title?.trim() || undefined,
        round: typeof body.round === "number" ? body.round : undefined,
        priorDecisions: Array.isArray(body.priorDecisions) ? body.priorDecisions : undefined,
        requestDeeperRound: Boolean(body.requestDeeperRound),
        mentionedPaths: Array.isArray(body.mentionedPaths) ? body.mentionedPaths : undefined,
      });
      return c.json({ alignment });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, msg.includes("Repository not found") ? 404 : 400);
    }
  });

  // --- Module 2A: On-Demand Before vs After Pixel Visual Diff ---
  app.post("/api/tickets/:id/visual-diff", async (c) => {
    const id = c.req.param("id");
    const ticket = await stateStore.getTicket(id);
    if (!ticket) {
      return c.json({ error: "Ticket not found" }, 404);
    }
    const repo = await stateStore.getRepo(ticket.repoId);
    if (!repo) {
      return c.json({ error: "Repository not found" }, 404);
    }
    if (!kernel.previewProvider) {
      return c.json({ error: "Preview provider is not enabled" }, 400);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      routePath?: string;
      viewportWidth?: number;
      viewportHeight?: number;
    };
    try {
      const report = await captureTicketBeforeAfterVisualDiff({
        ticket,
        repo,
        dataDir: kernel.dataDir,
        stateStore,
        artifactStore,
        previewProvider: kernel.previewProvider,
        routePath: body.routePath,
        viewportWidth: body.viewportWidth,
        viewportHeight: body.viewportHeight,
        captureScreenshot: options?.captureScreenshot,
      });
      const updatedTicket = await stateStore.getTicket(id);
      return c.json({ report, ticket: updatedTicket }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  // --- Module 2B: Annotated Red-Box Screenshot Rework ---
  app.post("/api/tickets/:id/visual-rework", async (c) => {
    const id = c.req.param("id");
    const existing = await stateStore.getTicket(id);
    if (!existing) {
      return c.json({ error: "Ticket not found" }, 404);
    }
    const repo = await stateStore.getRepo(existing.repoId);
    const body = (await c.req.json().catch(() => ({}))) as {
      annotatedImageBase64?: string;
      instruction?: string;
      routePath?: string;
      boxes?: Array<{ x: number; y: number; width: number; height: number; label?: string }>;
      preferredModelId?: string;
    };
    if (!body.annotatedImageBase64?.trim() && !body.instruction?.trim()) {
      return c.json({ error: "annotatedImageBase64 or instruction is required" }, 400);
    }

    try {
      const savedSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
      let nextTicket = existing;

      if (body.annotatedImageBase64?.trim()) {
        const pngBytes = decodeBase64Bytes(body.annotatedImageBase64);
        const rawAtt = await saveContextImageAttachment({
          dataDir: kernel.dataDir,
          fileName: `visual_rework_${Date.now()}.png`,
          mimeType: "image/png",
          bytes: pngBytes,
        });
        const [enriched] =
          (await enrichAttachmentsWithVisionDigest({
            attachments: [rawAtt],
            setupConfig: normalizeSystemSetupConfig(savedSetup),
            repo,
            targetModelId: body.preferredModelId?.trim() || existing.preferredModelId,
            userPrompt: body.instruction ?? "Visual UI annotation rework",
          })) ?? [];
        nextTicket = {
          ...existing,
          ...(body.preferredModelId?.trim()
            ? { preferredModelId: body.preferredModelId.trim() }
            : {}),
          inlineMemory: {
            ...existing.inlineMemory,
            attachments: [...(existing.inlineMemory.attachments ?? []), enriched ?? rawAtt],
          },
          updatedAt: nowIso(),
        };
        await stateStore.saveTicket(nextTicket);
      }

      const boxLines = Array.isArray(body.boxes)
        ? body.boxes.map(
            (b, idx) =>
              `- Red Box #${idx + 1} (x=${Math.round(b.x * 100)}%, y=${Math.round(b.y * 100)}%, w=${Math.round(b.width * 100)}%, h=${Math.round(b.height * 100)}%): ${b.label?.trim() || "Adjust visual region"}`,
          )
        : [];
      const summaryNote = [
        `[VISUAL PREVIEW REWORK${body.routePath ? ` on ${body.routePath}` : ""}]`,
        body.instruction?.trim() || "Fix the UI region(s) highlighted with red boxes in the attached screenshot.",
        ...(boxLines.length > 0 ? [`Highlighted Regions:\n${boxLines.join("\n")}`] : []),
      ].join("\n");

      const { ticket } = await kernel.submitTicketReviewComments(id, {
        mode: "request_changes",
        summaryNote,
        comments: [],
      });
      void kernel.tick();
      return c.json({ ticket });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  // --- Module 4A: Repo + Global SKILL.md Discovery ---
  app.get("/api/skills", async (c) => {
    const repoId = c.req.query("repoId")?.trim() || undefined;
    const repo = repoId && repoId !== "__all__" ? await stateStore.getRepo(repoId) : null;
    const skills = await discoverAvailableSkills({
      rootRepoPath: repo?.rootPath,
      globalSkillsDir: options?.globalSkillsDir,
    });
    return c.json({
      skills,
      repoPolicy: repo
        ? {
            repoId: repo.id,
            skillsEnabled: repo.skillsEnabled !== false,
            pinnedSkillIds: repo.pinnedSkillIds ?? [],
            disabledSkillIds: repo.disabledSkillIds ?? [],
          }
        : null,
    });
  });

  // --- Module 4B: Worker MCP Bridge Management (Scan Local / Upsert / Delete / Live Test) ---
  app.get("/api/setup/mcp-servers", async (c) => {
    const saved = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    const servers = (saved?.workerMcpServers ?? []).map(toPublicWorkerMcpServer);
    return c.json({ servers });
  });

  app.post("/api/setup/mcp-servers/scan-local", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { importNow?: boolean };
    const repos = await stateStore.listRepos();
    const discoveredRaw = await scanLocalMcpClientConfigs({
      homeDir: options?.mcpHomeDir,
      repoRootPaths: repos.map((r) => r.rootPath),
    });

    if (!body.importNow) {
      return c.json({
        discovered: discoveredRaw.map(toPublicWorkerMcpServer),
        importedCount: 0,
      });
    }

    const existingSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    const scanReport =
      (await stateStore.getSystemSetting<CliScanReport>("last_cli_scan")) ??
      (await scanner.scanAll());
    const baseSetup = normalizeSystemSetupConfig(existingSetup, scanReport);
    const currentServers = [...(baseSetup.workerMcpServers ?? [])];
    const existingNames = new Set(currentServers.map((s) => s.name.trim().toLowerCase()));
    let importedCount = 0;

    for (const cand of discoveredRaw) {
      const key = cand.name.trim().toLowerCase();
      if (existingNames.has(key)) continue;
      existingNames.add(key);
      currentServers.push(cand);
      importedCount += 1;
    }

    const nextSetup: SystemSetupConfig = {
      ...baseSetup,
      workerMcpServers: currentServers,
      updatedAt: nowIso(),
    };
    await stateStore.setSystemSetting("setup_config", nextSetup);

    return c.json({
      discovered: discoveredRaw.map(toPublicWorkerMcpServer),
      importedCount,
      servers: currentServers.map(toPublicWorkerMcpServer),
    });
  });

  app.post("/api/setup/mcp-servers", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      transport?: "stdio" | "http";
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
      headers?: Record<string, string>;
      enabled?: boolean;
      readOnlyFilter?: boolean;
      repoIds?: string[];
      clearSecrets?: boolean;
    };

    const name = body.name?.trim() ?? "";
    if (!name) {
      return c.json({ error: "MCP server name is required" }, 400);
    }
    if (name.toLowerCase() === "super-work") {
      return c.json({ error: "Cannot bridge super-work's own MCP server into inner workers" }, 400);
    }
    const transport = body.transport === "http" ? "http" : "stdio";
    if (transport === "http" && !body.url?.trim()) {
      return c.json({ error: "url is required for HTTP MCP server" }, 400);
    }
    if (transport === "stdio" && !body.command?.trim()) {
      return c.json({ error: "command is required for stdio MCP server" }, 400);
    }

    const existingSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    const scanReport =
      (await stateStore.getSystemSetting<CliScanReport>("last_cli_scan")) ??
      (await scanner.scanAll());
    const baseSetup = normalizeSystemSetupConfig(existingSetup, scanReport);
    const list = [...(baseSetup.workerMcpServers ?? [])];
    const id = body.id?.trim() || newId("mcp");
    const prevIdx = list.findIndex((s) => s.id === id);
    const prev = prevIdx >= 0 ? list[prevIdx] : undefined;

    const mergedEnv = body.clearSecrets
      ? undefined
      : body.env && Object.keys(body.env).length > 0
        ? { ...(prev?.env ?? {}), ...body.env }
        : prev?.env;
    const mergedHeaders = body.clearSecrets
      ? undefined
      : body.headers && Object.keys(body.headers).length > 0
        ? { ...(prev?.headers ?? {}), ...body.headers }
        : prev?.headers;

    const nextServer: WorkerMcpServerConfig = {
      id,
      name,
      transport,
      ...(transport === "stdio"
        ? {
            command: body.command!.trim(),
            args: Array.isArray(body.args)
              ? body.args.map((a) => String(a).trim()).filter(Boolean)
              : prev?.args,
            ...(mergedEnv ? { env: mergedEnv } : {}),
          }
        : {
            url: body.url!.trim(),
            ...(mergedHeaders ? { headers: mergedHeaders } : {}),
          }),
      enabled: body.enabled ?? prev?.enabled ?? true,
      readOnlyFilter: body.readOnlyFilter ?? prev?.readOnlyFilter ?? true,
      repoIds: Array.isArray(body.repoIds)
        ? body.repoIds.map((r) => String(r).trim()).filter(Boolean)
        : prev?.repoIds,
      importedFrom: prev?.importedFrom ?? "manual",
    };

    if (prevIdx >= 0) {
      list[prevIdx] = nextServer;
    } else {
      list.push(nextServer);
    }

    const nextSetup: SystemSetupConfig = {
      ...baseSetup,
      workerMcpServers: list,
      updatedAt: nowIso(),
    };
    await stateStore.setSystemSetting("setup_config", nextSetup);

    return c.json({
      server: toPublicWorkerMcpServer(nextServer),
      servers: list.map(toPublicWorkerMcpServer),
    });
  });

  app.delete("/api/setup/mcp-servers/:id", async (c) => {
    const id = c.req.param("id");
    const existingSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    if (!existingSetup?.workerMcpServers?.some((s) => s.id === id)) {
      return c.json({ error: "MCP server not found" }, 404);
    }
    const nextList = existingSetup.workerMcpServers.filter((s) => s.id !== id);
    await stateStore.setSystemSetting<SystemSetupConfig>("setup_config", {
      ...existingSetup,
      workerMcpServers: nextList,
      updatedAt: nowIso(),
    });
    return c.json({ ok: true, servers: nextList.map(toPublicWorkerMcpServer) });
  });

  app.post("/api/setup/mcp-servers/:id/test", async (c) => {
    const id = c.req.param("id");
    const existingSetup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    const srv = existingSetup?.workerMcpServers?.find((s) => s.id === id);
    if (!srv) {
      return c.json({ error: "MCP server not found" }, 404);
    }
    const started = Date.now();
    const repos = await stateStore.listRepos();
    const cwd = repos[0]?.rootPath ?? process.cwd();
    try {
      const unfilteredServer: WorkerMcpServerConfig = { ...srv, readOnlyFilter: false };
      const allTools = await listServerMcpTools({
        server: unfilteredServer,
        stage: "implement",
        cwd,
        timeoutMs: 8_000,
      });
      const readOnlyTools = allTools.filter((t) =>
        isReadOnlyMcpTool({ name: t.rawToolName, description: t.description }),
      );
      const effectiveTools = srv.readOnlyFilter !== false ? readOnlyTools : allTools;
      const blockedCount = allTools.length - effectiveTools.length;

      return c.json({
        ok: true,
        latencyMs: Math.max(1, Date.now() - started),
        totalDiscovered: allTools.length,
        allowedTools: effectiveTools.map((t) => t.rawToolName),
        blockedMutationTools: allTools
          .filter((t) => !effectiveTools.includes(t))
          .map((t) => t.rawToolName),
        blockedCount,
        message: `Connected (${effectiveTools.length} allowed tool(s)${blockedCount > 0 ? `, ${blockedCount} mutation tool(s) blocked by read-only filter` : ""})`,
      });
    } catch (err) {
      return c.json({
        ok: false,
        latencyMs: Math.max(1, Date.now() - started),
        allowedTools: [],
        blockedMutationTools: [],
        blockedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
