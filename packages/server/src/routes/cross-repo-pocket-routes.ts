// Server Routes — Cross-Repo Workspace Groups, Linked Previews, Barrier Revert,
// Single-Port Preview Proxy, Two-Way IM Channels & Pocket QR Pairing.

import {
  newId,
  nowIso,
  toPublicImChannelConfig,
  type ImBotPlatform,
  type ImChannelConfig,
  type ImTransportMode,
  type PocketStatusSummary,
  type SystemSetupConfig,
  type WorkspaceGroup,
  type WorkspaceGroupMember,
} from "@super-work/core";
import {
  discoverPocketCandidateUrls,
  isLoopbackAddress,
  searchRepoFiles,
  startFullStackLinkedPreview,
  type ImBridgeManager,
  type PocketPairingManager,
} from "@super-work/drivers";
import type { Context } from "hono";
import type { ServerRouteContext } from "./context.ts";

export interface CrossRepoPocketRouteDeps {
  imBridge: ImBridgeManager;
  pocketManager: PocketPairingManager;
  getServerBindInfo?: () => {
    host: string;
    port: number;
    httpsPort?: number;
    caCertPem?: string;
  };
}

async function readOrInitSetup(
  stateStore: ServerRouteContext["stateStore"],
): Promise<SystemSetupConfig> {
  const existing = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
  if (existing) return existing;
  return {
    initialized: false,
    llmPreset: "heuristic",
    llmBaseUrl: "",
    llmModel: "",
    preferredImplementEngine: "claude",
    preferredReviewEngine: "codex",
    updatedAt: nowIso(),
  };
}

export function registerCrossRepoPocketRoutes(
  ctx: ServerRouteContext,
  deps: CrossRepoPocketRouteDeps,
): void {
  const { app, kernel, stateStore } = ctx;
  const { imBridge, pocketManager } = deps;

  // ==========================================================================
  // 1. Cross-Repo Workspace Groups & Multi-Repo `@repo:file` Search (`Q1`–`Q3`)
  // ==========================================================================

  app.get("/api/workspace-groups", async (c) => {
    const setup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    return c.json({ groups: setup?.workspaceGroups ?? [] });
  });

  app.post("/api/workspace-groups", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      description?: string;
      members?: WorkspaceGroupMember[];
    };
    const name = body.name?.trim();
    if (!name) {
      return c.json({ error: "Workspace group name is required." }, 400);
    }
    const members = (Array.isArray(body.members) ? body.members : [])
      .filter((m) => m && typeof m.repoId === "string" && m.repoId.trim())
      .map((m) => ({
        repoId: m.repoId.trim(),
        role: m.role ?? "peer",
        ...(m.envMap && Object.keys(m.envMap).length > 0 ? { envMap: m.envMap } : {}),
      }));
    if (members.length < 2) {
      return c.json({ error: "Select at least 2 repositories to form a Workspace Group." }, 400);
    }

    const setup = await readOrInitSetup(stateStore);
    const groups = [...(setup.workspaceGroups ?? [])];
    const ts = nowIso();
    const existingIdx = body.id ? groups.findIndex((g) => g.id === body.id) : -1;

    let saved: WorkspaceGroup;
    if (existingIdx >= 0) {
      saved = {
        ...groups[existingIdx]!,
        name,
        description: body.description?.trim() || undefined,
        members,
        updatedAt: ts,
      };
      groups[existingIdx] = saved;
    } else {
      saved = {
        id: body.id?.trim() || newId("wsg"),
        name,
        description: body.description?.trim() || undefined,
        members,
        createdAt: ts,
        updatedAt: ts,
      };
      groups.push(saved);
    }

    await stateStore.setSystemSetting("setup_config", {
      ...setup,
      workspaceGroups: groups,
      updatedAt: ts,
    });
    return c.json({ group: saved, groups });
  });

  app.delete("/api/workspace-groups/:id", async (c) => {
    const id = c.req.param("id");
    const setup = await readOrInitSetup(stateStore);
    const before = setup.workspaceGroups ?? [];
    const next = before.filter((g) => g.id !== id);
    await stateStore.setSystemSetting("setup_config", {
      ...setup,
      workspaceGroups: next,
      updatedAt: nowIso(),
    });
    return c.json({ ok: true, groups: next });
  });

  app.get("/api/cross-repo/files", async (c) => {
    const query = (c.req.query("q") ?? "").trim();
    const groupId = c.req.query("groupId")?.trim();
    const allRepos = await stateStore.listRepos();
    const setup = await stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    const group = groupId
      ? (setup?.workspaceGroups ?? []).find((g) => g.id === groupId)
      : undefined;

    // Support `@repoPrefix:subQuery` or general query across all target repos
    let repoFilterPrefix = "";
    let fileQuery = query;
    const colonIdx = query.indexOf(":");
    if (colonIdx > 0) {
      repoFilterPrefix = query.slice(0, colonIdx).toLowerCase();
      fileQuery = query.slice(colonIdx + 1);
    }

    const targetRepos = allRepos.filter((r) => {
      if (group && !group.members.some((m) => m.repoId === r.id)) return false;
      if (repoFilterPrefix && !r.name.toLowerCase().includes(repoFilterPrefix) && !r.id.toLowerCase().includes(repoFilterPrefix)) {
        return false;
      }
      return true;
    });

    const perRepoLimit = Math.max(4, Math.floor(20 / Math.max(1, targetRepos.length)));
    const lists = await Promise.all(
      targetRepos.map(async (repo) => {
        const matches = await searchRepoFiles({
          rootRepoPath: repo.rootPath,
          query: fileQuery,
          forbiddenPaths: repo.forbiddenPaths,
          limit: perRepoLimit,
        }).catch(() => []);
        return matches.map((m) => ({
          path: `${repo.name}:${m.path}`,
          kind: m.kind,
          repoId: repo.id,
          repoName: repo.name,
        }));
      }),
    );

    return c.json({ files: lists.flat().slice(0, 20) });
  });

  app.post("/api/barriers/:groupId/linked-preview", async (c) => {
    const groupId = c.req.param("groupId");
    const body = (await c.req.json().catch(() => ({}))) as { ttlMinutes?: number };
    const previewProvider = kernel.previewProvider;
    const workspace = kernel.workspace;
    if (!previewProvider || !workspace) {
      return c.json({ error: "Preview provider is not configured on this daemon." }, 400);
    }

    const [tickets, repos, setup] = await Promise.all([
      stateStore.listTickets(),
      stateStore.listRepos(),
      stateStore.getSystemSetting<SystemSetupConfig>("setup_config"),
    ]);
    const epic = tickets.find((t) => t.id === groupId || t.barrierGroupId === groupId);
    const wsGroupId = epic?.inlineMemory.workspaceGroupId;
    const workspaceGroup = wsGroupId
      ? (setup?.workspaceGroups ?? []).find((g) => g.id === wsGroupId)
      : undefined;

    try {
      const linked = await startFullStackLinkedPreview({
        barrierGroupId: groupId,
        tickets,
        repos,
        workspaceGroup,
        previewProvider,
        workspace,
        ttlMinutes: body.ttlMinutes,
      });
      return c.json({ linked });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/barriers/:groupId/revert", async (c) => {
    const groupId = c.req.param("groupId");
    try {
      const result = await kernel.revertBarrierGroup(groupId);
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  // ==========================================================================
  // 2. Single-Port Authenticated Preview Reverse Proxy (`Q7`)
  // ==========================================================================

  const proxyPreviewHandler = async (c: Context) => {
    const previewIdOrTicketId = c.req.param("id");
    const previewProvider = kernel.previewProvider;
    if (!previewProvider) {
      return c.text("Preview provider unavailable", 503);
    }
    const allPreviews = await previewProvider.listPreviews();
    const session =
      allPreviews.find((p) => p.id === previewIdOrTicketId) ??
      allPreviews.find(
        (p) =>
          p.ticketId === previewIdOrTicketId &&
          (p.status === "ready" || p.status === "starting"),
      );
    if (!session || (session.status !== "ready" && session.status !== "starting")) {
      return c.html(
        `<!doctype html><html><body style="font-family:system-ui;background:#09090b;color:#a1a1aa;padding:32px;text-align:center"><h3>Preview session not active</h3><p>Start or renew the Live Preview Pod first.</p></body></html>`,
        404,
      );
    }

    const prefix = `/api/previews/${previewIdOrTicketId}/proxy`;
    const rawPath = c.req.path.startsWith(prefix)
      ? c.req.path.slice(prefix.length) || "/"
      : "/";
    const reqUrl = new URL(c.req.url);
    const upstreamTarget = `http://127.0.0.1:${session.port}${rawPath.startsWith("/") ? rawPath : `/${rawPath}`}${reqUrl.search}`;

    const forwardHeaders = new Headers();
    c.req.raw.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (lower === "host" || lower === "authorization" || lower === "cookie" || lower.startsWith("x-super-work-")) {
        return;
      }
      forwardHeaders.set(key, val);
    });

    try {
      const method = c.req.method;
      const upstreamRes = await fetch(upstreamTarget, {
        method,
        headers: forwardHeaders,
        body: method === "GET" || method === "HEAD" ? undefined : c.req.raw.body,
        redirect: "manual",
      });

      const contentType = upstreamRes.headers.get("content-type") ?? "";
      const outHeaders = new Headers();
      upstreamRes.headers.forEach((val, key) => {
        const lower = key.toLowerCase();
        if (lower === "content-encoding" || lower === "content-length" || lower === "transfer-encoding") {
          return;
        }
        outHeaders.set(key, val);
      });

      if (contentType.includes("text/html")) {
        const html = await upstreamRes.text();
        const baseHref = `${prefix}/`;
        const rewritten = html
          .replace(/(href|src|action)=(["'])\/(?!\/|api\/previews\/)/gi, `$1=$2${baseHref}`)
          .replace(/<head([^>]*)>/i, `<head$1><base href="${baseHref}">`);
        return new Response(rewritten, {
          status: upstreamRes.status,
          headers: outHeaders,
        });
      }

      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    } catch (err) {
      return c.text(
        `Preview proxy upstream unreachable (${session.url}): ${err instanceof Error ? err.message : String(err)}`,
        502,
      );
    }
  };

  app.all("/api/previews/:id/proxy", proxyPreviewHandler);
  app.all("/api/previews/:id/proxy/*", proxyPreviewHandler);

  // ==========================================================================
  // 3. Zero-Public-IP Two-Way IM Channels (`Q4` + `Q5`)
  // ==========================================================================

  app.get("/api/im/channels", async (c) => {
    const [channels, statuses, auditLogs] = await Promise.all([
      imBridge.getChannels(),
      imBridge.getRuntimeStatuses(),
      imBridge.listAuditLogs(40),
    ]);
    return c.json({
      channels: channels.map(toPublicImChannelConfig),
      statuses,
      auditLogs,
    });
  });

  app.post("/api/im/channels", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      platform?: ImBotPlatform;
      name?: string;
      enabled?: boolean;
      transport?: ImTransportMode;
      botToken?: string;
      appToken?: string;
      appId?: string;
      verificationToken?: string;
      allowedSenderIds?: string[] | string;
      defaultTargetId?: string;
      defaultRepoId?: string;
      pushOnNeedsYou?: boolean;
      pushOnDelivered?: boolean;
      pushOnBlocked?: boolean;
      attachPreviewScreenshot?: boolean;
    };

    const platform: ImBotPlatform =
      body.platform === "feishu" || body.platform === "slack" ? body.platform : "telegram";
    const defaultTransport: ImTransportMode =
      platform === "telegram" ? "long_poll" : "websocket";
    const transport: ImTransportMode =
      body.transport === "long_poll" || body.transport === "websocket" || body.transport === "webhook"
        ? body.transport
        : defaultTransport;

    const allowedSenderIds = (
      Array.isArray(body.allowedSenderIds)
        ? body.allowedSenderIds
        : typeof body.allowedSenderIds === "string"
          ? body.allowedSenderIds.split(/[\s,;]+/)
          : []
    )
      .map((s) => String(s).trim())
      .filter(Boolean);

    if (allowedSenderIds.length === 0) {
      return c.json(
        {
          error:
            "At least one authorized Sender / User ID is required in allowedSenderIds (security allowlist cannot be empty).",
        },
        400,
      );
    }

    const setup = await readOrInitSetup(stateStore);
    const list = [...(setup.imChannels ?? [])];
    const ts = nowIso();
    const existingIdx = body.id ? list.findIndex((ch) => ch.id === body.id) : -1;
    const prev = existingIdx >= 0 ? list[existingIdx] : undefined;

    const saved: ImChannelConfig = {
      id: prev?.id ?? body.id?.trim() ?? newId("imc"),
      platform,
      name: body.name?.trim() || prev?.name || `${platform.toUpperCase()} Bot`,
      enabled: body.enabled ?? prev?.enabled ?? true,
      transport,
      botToken: body.botToken !== undefined ? body.botToken.trim() || undefined : prev?.botToken,
      appToken: body.appToken !== undefined ? body.appToken.trim() || undefined : prev?.appToken,
      appId: body.appId !== undefined ? body.appId.trim() || undefined : prev?.appId,
      verificationToken:
        body.verificationToken !== undefined
          ? body.verificationToken.trim() || undefined
          : prev?.verificationToken,
      allowedSenderIds,
      defaultTargetId:
        body.defaultTargetId !== undefined
          ? body.defaultTargetId.trim() || undefined
          : prev?.defaultTargetId,
      defaultRepoId:
        body.defaultRepoId !== undefined
          ? body.defaultRepoId.trim() || undefined
          : prev?.defaultRepoId,
      pushOnNeedsYou: body.pushOnNeedsYou ?? prev?.pushOnNeedsYou ?? true,
      pushOnDelivered: body.pushOnDelivered ?? prev?.pushOnDelivered ?? true,
      pushOnBlocked: body.pushOnBlocked ?? prev?.pushOnBlocked ?? true,
      attachPreviewScreenshot: body.attachPreviewScreenshot ?? prev?.attachPreviewScreenshot ?? true,
      createdAt: prev?.createdAt ?? ts,
      updatedAt: ts,
    };

    if (existingIdx >= 0) {
      list[existingIdx] = saved;
    } else {
      list.push(saved);
    }

    await stateStore.setSystemSetting("setup_config", {
      ...setup,
      imChannels: list,
      updatedAt: ts,
    });
    await imBridge.syncChannels(kernel);

    return c.json({
      channel: toPublicImChannelConfig(saved),
      channels: list.map(toPublicImChannelConfig),
      statuses: await imBridge.getRuntimeStatuses(),
    });
  });

  app.delete("/api/im/channels/:id", async (c) => {
    const id = c.req.param("id");
    const setup = await readOrInitSetup(stateStore);
    const next = (setup.imChannels ?? []).filter((ch) => ch.id !== id);
    await stateStore.setSystemSetting("setup_config", {
      ...setup,
      imChannels: next,
      updatedAt: nowIso(),
    });
    await imBridge.syncChannels(kernel);
    return c.json({
      ok: true,
      channels: next.map(toPublicImChannelConfig),
    });
  });

  app.post("/api/im/channels/:id/test", async (c) => {
    const id = c.req.param("id");
    const channels = await imBridge.getChannels();
    const channel = channels.find((ch) => ch.id === id);
    if (!channel) return c.json({ error: "IM channel not found" }, 404);
    const target = channel.defaultTargetId?.trim() || channel.allowedSenderIds[0];
    if (!target) {
      return c.json({ error: "Configure defaultTargetId or allowedSenderIds to send a test card." }, 400);
    }
    try {
      const sent = await imBridge.sendChannelCard({
        channel,
        targetChatId: target,
        title: "Two-Way IM Bridge Connected",
        body: "Reply directly to this message or send any requirement to dispatch autonomous tasks.",
        colorTemplate: "green",
      });
      return c.json({ ok: true, messageId: sent.messageId });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/im/webhook/:channelId", async (c) => {
    const channelId = c.req.param("channelId");
    const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const channels = await imBridge.getChannels();
    const channel = channels.find((ch) => ch.id === channelId);
    if (channel?.verificationToken?.trim()) {
      const tokenInBody = String(
        payload.token ??
          (payload.header as Record<string, unknown> | undefined)?.token ??
          c.req.header("x-telegram-bot-api-secret-token") ??
          "",
      );
      if (tokenInBody !== channel.verificationToken.trim()) {
        return c.json({ error: "Invalid IM webhook verification token" }, 401);
      }
    }
    const res = await imBridge.handleWebhookPayload(kernel, channelId, payload);
    if (res.challenge !== undefined) {
      return c.json({ challenge: res.challenge });
    }
    return c.json(res, res.ok ? 200 : 403);
  });

  // ==========================================================================
  // 4. Pocket Command Center Pairing & Network Management (`Q6` + `Q7`)
  // ==========================================================================

  app.get("/api/pocket/ca.crt", (c) => {
    const caCertPem = deps.getServerBindInfo?.().caCertPem;
    if (!caCertPem) {
      return c.text("Pocket local Root CA is not available on this host.", 404);
    }
    return new Response(caCertPem, {
      headers: {
        "Content-Type": "application/x-x509-ca-cert",
        "Content-Disposition": 'attachment; filename="super-work-pocket-ca.crt"',
        "Cache-Control": "no-cache",
      },
    });
  });

  app.get("/api/pocket/status", async (c) => {
    const bindInfo = deps.getServerBindInfo?.() ?? {
      host: process.env.HOST?.trim() || "127.0.0.1",
      port: Number(process.env.PORT ?? 4318),
    };
    const [network, devices] = await Promise.all([
      pocketManager.getNetworkConfig(),
      pocketManager.listDevices(),
    ]);
    const lanListenActive = !isLoopbackAddress(bindInfo.host);
    const candidateEndpoints = discoverPocketCandidateUrls({
      port: bindInfo.port,
      httpsPort: bindInfo.httpsPort,
      preferTailscale: network.preferTailscale,
      customPublicUrl: network.customPublicUrl,
    });
    const summary: PocketStatusSummary = {
      network,
      listeningHost: bindInfo.host,
      listeningPort: bindInfo.port,
      httpsPort: bindInfo.httpsPort,
      caCertAvailable: Boolean(bindInfo.caCertPem),
      caCertDownloadPath: bindInfo.caCertPem ? "/api/pocket/ca.crt" : undefined,
      lanListenActive,
      needsDaemonReload: network.enabled !== lanListenActive,
      candidateEndpoints,
      devices,
    };
    return c.json(summary);
  });

  app.patch("/api/pocket/network", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      enabled?: boolean;
      preferTailscale?: boolean;
      customPublicUrl?: string;
    };
    const updated = await pocketManager.updateNetworkConfig(body);
    const bindInfo = deps.getServerBindInfo?.() ?? {
      host: process.env.HOST?.trim() || "127.0.0.1",
      port: Number(process.env.PORT ?? 4318),
    };
    const lanListenActive = !isLoopbackAddress(bindInfo.host);
    return c.json({
      network: updated,
      httpsPort: bindInfo.httpsPort,
      caCertAvailable: Boolean(bindInfo.caCertPem),
      lanListenActive,
      needsDaemonReload: updated.enabled !== lanListenActive,
      candidateEndpoints: discoverPocketCandidateUrls({
        port: bindInfo.port,
        httpsPort: bindInfo.httpsPort,
        preferTailscale: updated.preferTailscale,
        customPublicUrl: updated.customPublicUrl,
      }),
    });
  });

  app.post("/api/pocket/pair", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      preferredBaseUrl?: string;
    };
    const bindInfo = deps.getServerBindInfo?.() ?? {
      host: "127.0.0.1",
      port: Number(process.env.PORT ?? 4318),
    };
    const challenge = await pocketManager.createPairingChallenge({
      port: bindInfo.port,
      httpsPort: bindInfo.httpsPort,
      preferredBaseUrl: body.preferredBaseUrl,
    });
    return c.json(challenge);
  });

  app.post("/api/pocket/pair/exchange", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      code?: string;
      deviceName?: string;
    };
    const peerIp = c.req.header("x-super-work-peer-ip") ?? undefined;
    const result = await pocketManager.exchangePairingChallenge({
      codeOrPin: String(body.code ?? ""),
      deviceName: body.deviceName,
      userAgent: c.req.header("user-agent") ?? undefined,
      remoteIp: peerIp,
    });
    if (!result) {
      return c.json(
        { error: "Pairing code is invalid, expired, or already used." },
        401,
      );
    }
    c.header(
      "Set-Cookie",
      `sw_pocket_token=${encodeURIComponent(result.deviceToken)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000`,
    );
    return c.json(result);
  });

  app.delete("/api/pocket/devices/:id", async (c) => {
    const id = c.req.param("id");
    const ok = await pocketManager.revokeDevice(id);
    if (!ok) return c.json({ error: "Device session not found" }, 404);
    return c.json({ ok: true, devices: await pocketManager.listDevices() });
  });
}
