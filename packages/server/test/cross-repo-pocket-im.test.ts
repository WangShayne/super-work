import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SuperWorkKernel,
  evaluateCrossRepoContractDrift,
  nowIso,
} from "@super-work/core";
import {
  FsArtifactStore,
  GhOutboxExecutor,
  GitWorktreeProvider,
  HeuristicControlLLM,
  ImBridgeManager,
  MockWorkerDriver,
  PocketPairingManager,
  SqliteStateStore,
  WorktreePreviewManager,
  decodeFeishuWsFrame,
  encodeFeishuWsFrame,
  encodeRgbaPng,
  ensurePocketTlsBundle,
  isPrivateLanIpv4,
  isTailscaleIpv4,
  runGit,
} from "@super-work/drivers";
import { createServerApp } from "../src/app.ts";

const tempDirs: string[] = [];
const activePreviewsToStop: WorktreePreviewManager[] = [];
const activeFixturesToCleanup: Array<{ kernel: SuperWorkKernel; stateStore: SqliteStateStore; imBridge: ImBridgeManager }> = [];

afterEach(async () => {
  while (activePreviewsToStop.length > 0) {
    const pm = activePreviewsToStop.pop()!;
    await pm.stopAll().catch(() => {});
  }
  while (activeFixturesToCleanup.length > 0) {
    const fx = activeFixturesToCleanup.pop()!;
    fx.imBridge.stopAll();
    await fx.kernel.stop().catch(() => {});
    fx.stateStore.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function initGitRepo(repoDir: string, files: Record<string, string>) {
  await mkdir(repoDir, { recursive: true });
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(repoDir, relPath);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  await runGit(["init", "-b", "main"], repoDir);
  await runGit(["config", "user.email", "test@example.com"], repoDir);
  await runGit(["config", "user.name", "Super Work Test"], repoDir);
  await runGit(["add", "."], repoDir);
  await runGit(["commit", "-m", "chore: initial commit"], repoDir);
}

async function createMultiRepoFixture() {
  const root = await mkdtemp(join(tmpdir(), "sw-xrepo-pocket-test-"));
  tempDirs.push(root);

  const apiDir = join(root, "api-server");
  const webDir = join(root, "admin-web");
  const sdkDir = join(root, "shared-sdk");
  const dataDir = join(root, "data");
  const globalSkillsDir = join(root, "global-skills");
  await mkdir(dataDir, { recursive: true });
  await mkdir(globalSkillsDir, { recursive: true });

  await initGitRepo(apiDir, {
    "package.json": JSON.stringify({
      name: "api-server",
      scripts: {
        dev: "bun -e 'const p = Number(process.env.PORT || 4001); Bun.serve({ port: p, hostname: \"127.0.0.1\", fetch: () => new Response(JSON.stringify({ ok: true, service: \"api-server\" }), { headers: { \"content-type\": \"application/json\" } }) }); setInterval(() => {}, 10000);'",
      },
    }),
    "src/routes.ts": `export const routes = ["/api/health"];\n`,
  });

  await initGitRepo(webDir, {
    "package.json": JSON.stringify({
      name: "admin-web",
      scripts: {
        dev: "bun -e 'const p = Number(process.env.PORT || 4002); const up = process.env.VITE_API_URL || \"none\"; Bun.serve({ port: p, hostname: \"127.0.0.1\", fetch: () => new Response(\"<!doctype html><html><head><title>Admin</title></head><body><script src=\\\"/app.js\\\"></script><div id=\\\"up\\\">\" + up + \"</div></body></html>\", { headers: { \"content-type\": \"text/html\" } }) }); setInterval(() => {}, 10000);'",
      },
    }),
    "src/App.tsx": `export const App = () => "<div>Admin Web</div>";\n`,
  });

  await initGitRepo(sdkDir, {
    "package.json": JSON.stringify({ name: "shared-sdk" }),
    "src/index.ts": `export interface OrderId { id: string }\n`,
  });

  const stateStore = new SqliteStateStore(join(dataDir, "super-work.db"));
  const artifactStore = new FsArtifactStore(join(dataDir, "artifacts"));
  const workspace = new GitWorktreeProvider(join(dataDir, "worktrees"), { globalSkillsDir });
  const previewProvider = new WorktreePreviewManager({
    defaultTtlMinutes: 15,
    startupTimeoutMs: 6_000,
  });
  activePreviewsToStop.push(previewProvider);

  const sentImMessages: Array<{
    url: string;
    body?: unknown;
    hasPhoto?: boolean;
  }> = [];
  let tgMsgSeq = 500;
  const mockImFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const isPhoto = url.endsWith("/sendPhoto");
    let parsedBody: unknown;
    if (typeof init?.body === "string") {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    sentImMessages.push({ url, body: parsedBody, hasPhoto: isPhoto });
    return new Response(
      JSON.stringify({
        ok: true,
        code: 0,
        tenant_access_token: "t_mock",
        data: { message_id: `om_${++tgMsgSeq}`, image_key: "img_v2_mock" },
        result: { message_id: ++tgMsgSeq },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  const pocketManager = new PocketPairingManager(stateStore, { defaultPort: 4318 });
  const imBridge = new ImBridgeManager({
    stateStore,
    artifactStore,
    dataDir,
    fetchImpl: mockImFetch,
    disableBackgroundSockets: true,
  });

  const kernel = new SuperWorkKernel({
    stateStore,
    artifactStore,
    workspace,
    llm: new HeuristicControlLLM(),
    drivers: [new MockWorkerDriver()],
    outboxExecutor: new GhOutboxExecutor(workspace),
    previewProvider,
    dataDir,
  });
  imBridge.attachToKernel(kernel);
  activeFixturesToCleanup.push({ kernel, stateStore, imBridge });

  const ts = nowIso();
  await stateStore.upsertRepo({
    id: "repo_api",
    name: "api-server",
    rootPath: apiDir,
    baseBranch: "main",
    mode: "auto",
    autonomyPreset: "guarded",
    deliveryGatePolicy: "always_signoff",
    defaultDeliveryChannel: "local_merge",
    defaultTemplate: "fast",
    preferredImplementEngine: "mock",
    preferredReviewEngine: "mock",
    verificationCommands: [],
    createdAt: ts,
    updatedAt: ts,
  });
  await stateStore.upsertRepo({
    id: "repo_web",
    name: "admin-web",
    rootPath: webDir,
    baseBranch: "main",
    mode: "auto",
    autonomyPreset: "guarded",
    deliveryGatePolicy: "always_signoff",
    defaultDeliveryChannel: "local_merge",
    defaultTemplate: "fast",
    preferredImplementEngine: "mock",
    preferredReviewEngine: "mock",
    verificationCommands: [],
    createdAt: ts,
    updatedAt: ts,
  });
  await stateStore.upsertRepo({
    id: "repo_sdk",
    name: "shared-sdk",
    rootPath: sdkDir,
    baseBranch: "main",
    mode: "auto",
    autonomyPreset: "guarded",
    deliveryGatePolicy: "always_signoff",
    defaultDeliveryChannel: "local_merge",
    defaultTemplate: "fast",
    preferredImplementEngine: "mock",
    preferredReviewEngine: "mock",
    verificationCommands: [],
    createdAt: ts,
    updatedAt: ts,
  });

  const app = createServerApp({
    kernel,
    stateStore,
    artifactStore,
    imBridge,
    pocketManager,
    dataDir,
    allowTestPeerIpHeader: true,
    getServerBindInfo: () => ({ host: "0.0.0.0", port: 4318 }),
  });

  return {
    root,
    app,
    kernel,
    stateStore,
    artifactStore,
    workspace,
    previewProvider,
    imBridge,
    pocketManager,
    sentImMessages,
    apiDir,
    webDir,
  };
}

describe("v2.0.0 Features — Cross-Repo Full-Stack Orchestration, Two-Way IM & Pocket Command Center", () => {
  test("1. WorkspaceGroups, cross-repo @repo:file search, Contract-First Parallel vs Shared-SDK Sequential routing", async () => {
    const { app } = await createMultiRepoFixture();

    // 1A. Cross-repo `@repo:file` search across all registered repos
    const searchRes = await app.request("/api/cross-repo/files?q=api-server:routes");
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { files: Array<{ path: string }> };
    expect(searchJson.files.some((f) => f.path === "api-server:src/routes.ts")).toBe(true);

    // 1B. Create named Full-Stack WorkspaceGroup (API + Web -> Contract-First Parallel!)
    const grpRes = await app.request("/api/workspace-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Commerce Stack",
        members: [
          { repoId: "repo_api", role: "upstream" },
          {
            repoId: "repo_web",
            role: "downstream",
            envMap: { VITE_API_URL: "{{UPSTREAM_URL}}" },
          },
        ],
      }),
    });
    expect(grpRes.status).toBe(200);
    const { group } = (await grpRes.json()) as { group: { id: string } };

    // Preview intake on WorkspaceGroup -> Contract-First Parallel (`dependsOnKeys: []` on both!)
    const previewRes = await app.request("/api/intake/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repoId: group.id,
        workspaceGroupId: group.id,
        requirement: "新增订单创建接口 POST /api/orders 并在管理后台新增创建订单弹窗",
      }),
    });
    expect(previewRes.status).toBe(200);
    const { plan } = (await previewRes.json()) as {
      plan: {
        route: string;
        crossRepoContract?: {
          executionStrategy: string;
          endpoints: Array<{ method: string; pathOrSymbol: string }>;
        };
        epicPlan?: {
          releaseBarrier?: boolean;
          subtasks: Array<{ repoId?: string; dependsOnKeys: string[] }>;
        };
      };
    };
    expect(plan.route).toBe("epic_dag");
    expect(plan.crossRepoContract?.executionStrategy).toBe("contract_first_parallel");
    expect(plan.crossRepoContract?.endpoints.some((e) => e.method === "POST" && e.pathOrSymbol === "/api/orders")).toBe(true);
    expect(plan.epicPlan?.releaseBarrier).toBe(true);
    expect(plan.epicPlan?.subtasks.length).toBe(2);
    // Both upstream API & downstream Web start in parallel!
    expect(plan.epicPlan?.subtasks.every((s) => s.dependsOnKeys.length === 0)).toBe(true);

    // 1C. Shared-SDK compile-time dependency automatically switches to Sequential!
    const sdkGroupRes = await app.request("/api/workspace-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "SDK + API + Web",
        members: [
          { repoId: "repo_sdk", role: "shared_lib" },
          { repoId: "repo_api", role: "upstream" },
          { repoId: "repo_web", role: "downstream" },
        ],
      }),
    });
    const { group: sdkGroup } = (await sdkGroupRes.json()) as { group: { id: string } };
    const sdkPreviewRes = await app.request("/api/intake/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repoId: sdkGroup.id,
        workspaceGroupId: sdkGroup.id,
        requirement: "在共享库新增 export interface RefundDto 并在后端与前端接入",
      }),
    });
    const { plan: sdkPlan } = (await sdkPreviewRes.json()) as {
      plan: {
        crossRepoContract?: { executionStrategy: string };
        epicPlan?: { subtasks: Array<{ key: string; repoId?: string; dependsOnKeys: string[] }> };
      };
    };
    expect(sdkPlan.crossRepoContract?.executionStrategy).toBe("compile_time_sequential");
    const sdkSub = sdkPlan.epicPlan!.subtasks.find((s) => s.repoId === "repo_sdk")!;
    const apiSub = sdkPlan.epicPlan!.subtasks.find((s) => s.repoId === "repo_api")!;
    expect(sdkSub.dependsOnKeys).toEqual([]);
    expect(apiSub.dependsOnKeys).toContain(sdkSub.key);
  });

  test("2. Contract Drift Detection, Unified Cross-Repo Signoff, Dual-Worktree Linked Preview (+ :4318 Proxy) & 1-Click Atomic Group Revert", async () => {
    const { app, kernel, stateStore, workspace, apiDir, webDir } = await createMultiRepoFixture();

    // 2A. Verify deterministic Contract Drift detection when upstream renames endpoint
    const drift = evaluateCrossRepoContractDrift({
      contract: {
        id: "crc_test",
        summary: "Orders API",
        executionStrategy: "contract_first_parallel",
        upstreamRepoId: "repo_api",
        downstreamRepoIds: ["repo_web"],
        endpoints: [{ method: "POST", pathOrSymbol: "/api/orders" }],
        createdAt: nowIso(),
      },
      upstreamTicketId: "tkt_up",
      upstreamDiffText: `diff --git a/src/routes.ts b/src/routes.ts\n+app.post("/api/v2/orders", handler);\n+export interface CreateOrderResp { id: string }\n`,
    });
    expect(drift.drifted).toBe(true);
    expect(drift.missingEndpoints).toContain("POST /api/orders");
    expect(drift.reconcilePrompt).toContain("/api/v2/orders");

    // 2B. Dispatch real cross-repo intake from `__all__` via kernel (deterministic worktree staging)
    const intakeBody = (await kernel.intakeRequirement({
      repoId: "__all__",
      requirement: "在 @api-server:src/routes.ts 新增 POST /api/orders 接口，并在 @admin-web:src/App.tsx 调用展示",
    })) as {
      route: string;
      epic: { id: string; barrierGroupId: string };
      subtasks: Array<{ id: string; repoId: string }>;
    };
    expect(intakeBody.route).toBe("epic_dag");
    const barrierGroupId = intakeBody.epic.barrierGroupId;
    expect(Boolean(barrierGroupId)).toBe(true);
    expect(intakeBody.subtasks.length).toBe(2);

    // Prepare real Git commits in both subtask worktrees and advance them to delivery (`enqueueDeliveryOutbox`)
    for (const sub of intakeBody.subtasks) {
      const tkt = (await stateStore.getTicket(sub.id))!;
      const repo = (await stateStore.getRepo(sub.repoId))!;
      const ws = await workspace.prepareWorkspace(tkt, repo);
      const targetFile = sub.repoId === "repo_api" ? "src/orders.ts" : "src/OrdersModal.tsx";
      await writeFile(
        join(ws.worktreePath, targetFile),
        sub.repoId === "repo_api"
          ? `app.post("/api/orders", () => ({ ok: true }));\n`
          : `export const OrdersModal = () => "<div/>"\n`,
        "utf8",
      );
      await runGit(["add", "."], ws.worktreePath);
      await runGit(["commit", "-m", `feat: implement ${sub.repoId}`], ws.worktreePath);
      await stateStore.saveTicket({
        ...tkt,
        branchName: ws.branchName,
        worktreePath: ws.worktreePath,
        inlineMemory: {
          ...tkt.inlineMemory,
          stageNotes: [
            {
              stageRunId: `run_${sub.id}`,
              stage: "implement",
              engine: "mock",
              summary: `Implemented ${targetFile}`,
              changedFiles: [targetFile],
              verificationPassed: true,
              spillArtifactIds: [],
              createdAt: nowIso(),
            },
          ],
        },
        updatedAt: nowIso(),
      });
    }

    for (const sub of intakeBody.subtasks) {
      const fresh = (await stateStore.getTicket(sub.id))!;
      const repo = (await stateStore.getRepo(sub.repoId))!;
      await (kernel as unknown as { coordinatorCtx: () => { enqueueDeliveryOutbox: (t: unknown, r: unknown) => Promise<void> } })
        .coordinatorCtx()
        .enqueueDeliveryOutbox(fresh, repo);
    }

    // Verify ONLY ONE Unified Cross-Repo Sign-Off Card exists on parent Epic (no per-child card spam!)
    const pendingInbox = await stateStore.listInboxItems({ status: "pending" });
    expect(pendingInbox.length).toBe(1);
    const unifiedCard = pendingInbox[0]!;
    expect(unifiedCard.ticketId).toBe(intakeBody.epic.id);
    expect(unifiedCard.contextPayload.isUnifiedCrossRepoSignoff).toBe(true);

    // Verify Companion Cross-Repo PR/MR markdown block was injected into Outbox summaries
    const subOutboxes = await stateStore.listOutboxEntries({ ticketId: intakeBody.subtasks[0]!.id });
    expect(String(subOutboxes[0]?.payload.summary ?? "")).toContain(
      "Companion Cross-Repo Changes",
    );

    // 2C. Start Dual-Worktree Linked Full-Stack Preview (`POST /api/barriers/:groupId/linked-preview`)
    const linkedRes = await app.request(`/api/barriers/${barrierGroupId}/linked-preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ttlMinutes: 5 }),
    });
    expect(linkedRes.status).toBe(200);
    const { linked } = (await linkedRes.json()) as {
      linked: {
        upstreamPreview: { id: string; port: number; url: string };
        downstreamPreview: { id: string; port: number; proxyPath: string; linkedUpstreamPort: number };
      };
    };
    expect(linked.downstreamPreview.linkedUpstreamPort).toBe(linked.upstreamPreview.port);

    // Verify `:4318` Single-Port Authenticated Preview Reverse Proxy (`GET /api/previews/:id/proxy/`)
    const proxyRes = await app.request(linked.downstreamPreview.proxyPath);
    expect(proxyRes.status).toBe(200);
    const proxiedHtml = await proxyRes.text();
    expect(proxiedHtml).toContain(`http://127.0.0.1:${linked.upstreamPreview.port}`);
    expect(proxiedHtml).toContain(`<base href="/api/previews/${linked.downstreamPreview.id}/proxy/">`);

    // 2D. Approve Unified Sign-Off Card -> flush MergeTrain & Outbox -> verify both repos merged -> 1-Click Atomic Group Revert!
    await kernel.resolveInboxItem(unifiedCard.id, "approved", "Ship full-stack feature");
    await kernel.flushMergeTrain();
    await kernel.flushOutbox();
    await kernel.tick();

    const apiLogAfterMerge = (await runGit(["log", "--oneline", "-n", "2"], apiDir)).stdout;
    const webLogAfterMerge = (await runGit(["log", "--oneline", "-n", "2"], webDir)).stdout;
    expect(apiLogAfterMerge).toContain("Merge");
    expect(webLogAfterMerge).toContain("Merge");

    const revertRes = await app.request(`/api/barriers/${barrierGroupId}/revert`, {
      method: "POST",
    });
    expect(revertRes.status).toBe(200);
    const revertBody = (await revertRes.json()) as {
      revertedTickets: Array<{ repoName: string; revertCommitSha: string }>;
    };
    expect(revertBody.revertedTickets.length).toBe(2);
    // Downstream (`admin-web`) reverted BEFORE upstream (`api-server`)!
    expect(revertBody.revertedTickets[0]!.repoName).toBe("admin-web");
    expect(revertBody.revertedTickets[1]!.repoName).toBe("api-server");
  });

  test("3. Zero-Public-IP Two-Way IM Bridge: Feishu Protobuf Codec, Sender Allowlist Hard Fence, Screenshot Push & Quote-Reply Routing", async () => {
    const { app, kernel, stateStore, artifactStore, imBridge, sentImMessages } =
      await createMultiRepoFixture();

    // 3A. Feishu binary `pbbp2.Frame` protobuf round-trip verification
    const payloadBytes = new TextEncoder().encode(JSON.stringify({ header: { event_type: "im.message.receive_v1" } }));
    const encoded = encodeFeishuWsFrame({
      seqId: 42n,
      logId: 99n,
      service: 1001,
      method: 1,
      headers: [{ key: "type", value: "event" }],
      payloadEncoding: "utf8",
      payloadType: "application/json",
      payload: payloadBytes,
    });
    const decoded = decodeFeishuWsFrame(encoded);
    expect(decoded.seqId).toBe(42n);
    expect(decoded.method).toBe(1);
    expect(decoded.headers[0]).toEqual({ key: "type", value: "event" });
    expect(new TextDecoder().decode(decoded.payload)).toContain("im.message.receive_v1");

    // 3B. Empty `allowedSenderIds` must fail closed (`400`)
    const badChRes = await app.request("/api/im/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "telegram",
        name: "No Allowlist Bot",
        botToken: "123456:SECRET_BOT_TOKEN",
        allowedSenderIds: [],
      }),
    });
    expect(badChRes.status).toBe(400);

    // Register valid Telegram channel (secrets masked in public response!)
    const okChRes = await app.request("/api/im/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "telegram",
        name: "Ops Telegram Bot",
        botToken: "123456:SECRET_BOT_TOKEN_XYZ",
        allowedSenderIds: ["shayne_tg_1"],
        defaultTargetId: "chat_777",
        defaultRepoId: "repo_web",
        attachPreviewScreenshot: true,
      }),
    });
    expect(okChRes.status).toBe(200);
    const { channel } = (await okChRes.json()) as {
      channel: { id: string; hasBotToken: boolean; botToken?: string };
    };
    expect(channel.hasBotToken).toBe(true);
    expect(channel.botToken).toBeUndefined();

    const rawChannel = (await imBridge.getChannels())[0]!;

    // 3C. Unauthorized sender is strictly blocked and logged
    const blockedRes = await imBridge.processNormalizedInbound(kernel, rawChannel, {
      platform: "telegram",
      senderId: "intruder_999",
      chatId: "chat_999",
      messageId: "10",
      text: "Drop database",
    });
    expect(blockedRes.allowed).toBe(false);
    expect(blockedRes.action).toBe("blocked_sender");

    // 3D. Authorized sender natural-language dispatch + High-SNR NeedsYou screenshot push + Quote-Reply answer!
    const intakeIm = await imBridge.processNormalizedInbound(kernel, rawChannel, {
      platform: "telegram",
      senderId: "shayne_tg_1",
      chatId: "chat_777",
      messageId: "11",
      text: "为管理后台顶部栏增加通知角标",
    });
    expect(intakeIm.allowed).toBe(true);
    expect(intakeIm.action).toBe("intake");
    expect(Boolean(intakeIm.ticketId)).toBe(true);

    // Attach a PNG preview screenshot to the ticket & escalate a clarification question -> verify IM pushes photo card!
    const pngBytes = encodeRgbaPng(4, 4, new Uint8Array(4 * 4 * 4).fill(220));
    const art = await artifactStore.writeBinarySpill!(
      {
        ticketId: intakeIm.ticketId!,
        kind: "screenshot",
        summary: "Preview capture",
        ext: "png",
      },
      pngBytes,
    );
    await stateStore.saveArtifact(art);

    const createdTicket = (await stateStore.getTicket(intakeIm.ticketId!))!;
    await (kernel as unknown as {
      coordinatorCtx: () => {
        escalateTicket: (t: unknown, kind: string, summary: string, payload?: Record<string, unknown>) => Promise<void>;
      };
    })
      .coordinatorCtx()
      .escalateTicket(createdTicket, "clarification_request", "角标超过 99 时如何显示？", {
        clarification: {
          question: "角标超过 99 时如何显示？",
          options: ["99+", "精确数字"],
          recommendedOption: "99+",
        },
      });
    // Wait briefly for async event subscriber to dispatch photo card & record binding
    await new Promise((r) => setTimeout(r, 80));

    expect(sentImMessages.some((m) => m.hasPhoto === true)).toBe(true);
    const bindings = await stateStore.getSystemSetting<Array<{ messageId: string; inboxId?: string }>>(
      "im_message_bindings",
    );
    const inboxBinding = (bindings ?? []).find((b) => Boolean(b.inboxId))!;
    expect(Boolean(inboxBinding)).toBe(true);

    // User quote-replies directly to that Telegram card -> resolves the clarification InboxItem!
    const replyRes = await imBridge.processNormalizedInbound(kernel, rawChannel, {
      platform: "telegram",
      senderId: "shayne_tg_1",
      chatId: "chat_777",
      messageId: "99",
      replyToMessageId: inboxBinding.messageId,
      text: "显示 99+ 即可",
    });
    expect(replyRes.action).toBe("inbox_resolve");
    const resolvedItem = await stateStore.getInboxItem(inboxBinding.inboxId!);
    expect(resolvedItem?.status).toBe("approved");
    expect(resolvedItem?.resolutionNote).toBe("显示 99+ 即可");
  });

  test("4. Pocket Command Center: Loopback Zero-Friction, Non-Loopback Auth Fence, Single-Use QR/PIN Exchange & 1-Click Revoke", async () => {
    const { app, root, kernel, stateStore, artifactStore, pocketManager, imBridge } =
      await createMultiRepoFixture();
    expect(isTailscaleIpv4("100.64.0.1")).toBe(true);
    expect(isTailscaleIpv4("192.168.1.20")).toBe(false);
    expect(isPrivateLanIpv4("192.168.1.20")).toBe(true);

    // 4A. Loopback (`127.0.0.1`) passes without token (`200 OK`)
    const localRes = await app.request("/api/health", {
      headers: { "x-super-work-test-peer-ip": "127.0.0.1" },
    });
    expect(localRes.status).toBe(200);

    // 4B. Unpaired Tailscale / LAN phone (`100.88.10.5`) is strictly blocked (`401 pocketPairRequired`)
    const blockedPhoneRes = await app.request("/api/health", {
      headers: { "x-super-work-test-peer-ip": "100.88.10.5" },
    });
    expect(blockedPhoneRes.status).toBe(401);
    const blockedBody = (await blockedPhoneRes.json()) as { pocketPairRequired?: boolean };
    expect(blockedBody.pocketPairRequired).toBe(true);

    // 4C. Desktop generates 5-minute single-use QR pairing challenge
    const pairRes = await app.request("/api/pocket/pair", {
      method: "POST",
      headers: { "x-super-work-test-peer-ip": "127.0.0.1" },
    });
    expect(pairRes.status).toBe(200);
    const challenge = (await pairRes.json()) as {
      code: string;
      shortPin: string;
      qrSvg: string;
      pairUrl: string;
    };
    expect(challenge.qrSvg).toContain("<svg");
    expect(challenge.shortPin).toMatch(/^\d{6}$/);

    // 4D. Phone exchanges 6-digit PIN once -> receives `swd_...` token & HttpOnly cookie
    const exchRes = await app.request("/api/pocket/pair/exchange", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        "x-super-work-test-peer-ip": "100.88.10.5",
      },
      body: JSON.stringify({ code: challenge.shortPin }),
    });
    expect(exchRes.status).toBe(200);
    expect(exchRes.headers.get("set-cookie") ?? "").toContain("sw_pocket_token=");
    const { deviceToken, session } = (await exchRes.json()) as {
      deviceToken: string;
      session: { id: string; deviceName: string };
    };
    expect(deviceToken.startsWith("swd_")).toBe(true);
    expect(session.deviceName).toBe("iPhone Pocket");

    // Replaying the same one-time PIN or QR code MUST fail (`401`)!
    const replayRes = await app.request("/api/pocket/pair/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-super-work-test-peer-ip": "100.88.10.9" },
      body: JSON.stringify({ code: challenge.code }),
    });
    expect(replayRes.status).toBe(401);

    // 4E. Paired phone accesses API via Bearer OR Cookie (`200 OK`), then 1-Click Revoke blocks it immediately!
    const authedPhoneRes = await app.request("/api/health", {
      headers: {
        "x-super-work-test-peer-ip": "100.88.10.5",
        Cookie: `sw_pocket_token=${encodeURIComponent(deviceToken)}`,
      },
    });
    expect(authedPhoneRes.status).toBe(200);

    const revokeRes = await app.request(`/api/pocket/devices/${session.id}`, {
      method: "DELETE",
      headers: { "x-super-work-test-peer-ip": "127.0.0.1" },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevokeRes = await app.request("/api/health", {
      headers: {
        "x-super-work-test-peer-ip": "100.88.10.5",
        Authorization: `Bearer ${deviceToken}`,
      },
    });
    expect(afterRevokeRes.status).toBe(401);

    // 4F. Local Root CA + SAN Leaf TLS bundle & cross-origin ?token= HTTPS cookie sync for standalone PWA
    const tlsDir = join(root, "tls-test");
    const bundle = await ensurePocketTlsBundle(tlsDir, ["10.10.10.19", "100.88.10.5"]);
    expect(bundle).not.toBeNull();
    expect(bundle!.caCertPem).toContain("BEGIN CERTIFICATE");
    expect(bundle!.serverCertPem).toContain("BEGIN CERTIFICATE");

    const tlsApp = createServerApp({
      kernel,
      stateStore,
      artifactStore,
      pocketManager,
      imBridge,
      allowTestPeerIpHeader: true,
      getServerBindInfo: () => ({
        host: "0.0.0.0",
        port: 4318,
        httpsPort: 4319,
        caCertPem: bundle!.caCertPem,
      }),
    });

    // Unpaired phone on LAN can download public Root CA `.crt` without 401
    const caRes = await tlsApp.request("/api/pocket/ca.crt", {
      headers: { "x-super-work-test-peer-ip": "10.10.10.59" },
    });
    expect(caRes.status).toBe(200);
    expect(caRes.headers.get("content-type")).toBe("application/x-x509-ca-cert");
    expect(await caRes.text()).toContain("BEGIN CERTIFICATE");

    // Re-pair and verify cross-origin HTTPS `?token=swd_...` automatically plants `Secure` sw_pocket_token cookie
    const pair2 = (await (
      await tlsApp.request("/api/pocket/pair", {
        method: "POST",
        headers: { "x-super-work-test-peer-ip": "127.0.0.1" },
      })
    ).json()) as { shortPin: string; candidateUrls: Array<{ https?: boolean }> };
    expect(pair2.candidateUrls.some((c) => c.https === true)).toBe(true);
    const exch2 = (await (
      await tlsApp.request("/api/pocket/pair/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-super-work-test-peer-ip": "10.10.10.59" },
        body: JSON.stringify({ code: pair2.shortPin }),
      })
    ).json()) as { deviceToken: string };
    const httpsHandoffRes = await tlsApp.request(
      `/api/health?token=${encodeURIComponent(exch2.deviceToken)}`,
      {
        headers: {
          "x-super-work-test-peer-ip": "10.10.10.59",
          "x-super-work-proto": "https",
        },
      },
    );
    expect(httpsHandoffRes.status).toBe(200);
    const syncedCookie = httpsHandoffRes.headers.get("set-cookie") ?? "";
    expect(syncedCookie).toContain("sw_pocket_token=");
    expect(syncedCookie).toContain("Secure");
  });
});
