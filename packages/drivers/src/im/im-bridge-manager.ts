// v2.0.0 Unified Two-Way IM Bridge Manager (Feishu WS + Telegram Long-Poll + Slack Socket Mode + Webhook).

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ALL_PROJECTS_SCOPE_ID,
  buildImBindingKey,
  classifyHighSnrImPush,
  isTerminalTicketStatus,
  newId,
  nowIso,
  parseImInboundMessage,
  type ArtifactStore,
  type ContextImageAttachment,
  type ImAuditLogEntry,
  type ImBotPlatform,
  type ImChannelConfig,
  type ImChannelRuntimeStatus,
  type ImMessageBinding,
  type KernelEvent,
  type StateStore,
  type SuperWorkKernel,
  type SystemSetupConfig,
} from "@super-work/core";
import {
  decodeFeishuWsFrame,
  encodeFeishuWsFrame,
  extractFeishuInboundPayload,
  sendFeishuInteractiveMessage,
} from "./feishu-ws-codec.ts";
import {
  extractSlackSocketEnvelope,
  extractTelegramUpdate,
  openSlackSocketUrl,
  sendSlackCardMessage,
  sendTelegramCardMessage,
  type ExtractedImInboundEvent,
  type OutboundImButton,
} from "./telegram-slack-adapters.ts";

export const IM_BINDINGS_SETTING_KEY = "im_message_bindings";
export const IM_AUDIT_SETTING_KEY = "im_audit_log";

interface ActiveChannelWorker {
  configFingerprint: string;
  stop: () => void;
}

export class ImBridgeManager {
  private readonly fetchImpl: typeof fetch;
  private readonly dataDir: string;
  private readonly workers = new Map<string, ActiveChannelWorker>();
  private readonly runtimeStatuses = new Map<string, ImChannelRuntimeStatus>();
  private readonly lastAllowedChatByChannel = new Map<string, string>();
  private readonly notifiedEventKeys = new Set<string>();
  private cachedBindings: ImMessageBinding[] | null = null;
  private cachedAudit: ImAuditLogEntry[] | null = null;
  private unsubscribeKernel: (() => void) | null = null;

  constructor(
    private readonly deps: {
      stateStore: StateStore;
      artifactStore: ArtifactStore;
      dataDir: string;
      fetchImpl?: typeof fetch;
      disableBackgroundSockets?: boolean;
    },
  ) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.dataDir = deps.dataDir;
  }

  attachToKernel(kernel: SuperWorkKernel): () => void {
    this.unsubscribeKernel?.();
    this.unsubscribeKernel = kernel.subscribe((event) => {
      void this.handleKernelOutboundEvent(kernel, event).catch(() => {});
    });
    void this.syncChannels(kernel).catch(() => {});
    return () => {
      this.unsubscribeKernel?.();
      this.unsubscribeKernel = null;
      this.stopAll();
    };
  }

  stopAll(): void {
    for (const worker of this.workers.values()) {
      worker.stop();
    }
    this.workers.clear();
  }

  async getChannels(): Promise<ImChannelConfig[]> {
    const setup = await this.deps.stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    return setup?.imChannels ?? [];
  }

  async getRuntimeStatuses(): Promise<ImChannelRuntimeStatus[]> {
    const channels = await this.getChannels();
    return channels.map((ch) => {
      const existing = this.runtimeStatuses.get(ch.id);
      return (
        existing ?? {
          channelId: ch.id,
          platform: ch.platform,
          connected: ch.enabled && ch.transport === "webhook",
          transport: ch.transport,
        }
      );
    });
  }

  private async loadBindings(): Promise<ImMessageBinding[]> {
    if (this.cachedBindings) return this.cachedBindings;
    const saved = await this.deps.stateStore.getSystemSetting<ImMessageBinding[]>(
      IM_BINDINGS_SETTING_KEY,
    );
    this.cachedBindings = Array.isArray(saved) ? saved : [];
    return this.cachedBindings;
  }

  private async recordBinding(binding: ImMessageBinding): Promise<void> {
    const list = await this.loadBindings();
    const filtered = list.filter((b) => b.key !== binding.key);
    const next = [binding, ...filtered].slice(0, 300);
    this.cachedBindings = next;
    await this.deps.stateStore.setSystemSetting(IM_BINDINGS_SETTING_KEY, next);
  }

  async findBinding(
    platform: ImBotPlatform,
    chatId: string,
    messageId?: string,
  ): Promise<ImMessageBinding | undefined> {
    if (!messageId) return undefined;
    const key = buildImBindingKey(platform, chatId, messageId);
    const list = await this.loadBindings();
    return list.find((b) => b.key === key);
  }

  async listAuditLogs(limit = 50): Promise<ImAuditLogEntry[]> {
    if (!this.cachedAudit) {
      const saved = await this.deps.stateStore.getSystemSetting<ImAuditLogEntry[]>(
        IM_AUDIT_SETTING_KEY,
      );
      this.cachedAudit = Array.isArray(saved) ? saved : [];
    }
    return this.cachedAudit.slice(0, Math.max(1, limit));
  }

  private async appendAuditLog(entry: ImAuditLogEntry): Promise<void> {
    const existing = await this.listAuditLogs(100);
    const next = [entry, ...existing].slice(0, 100);
    this.cachedAudit = next;
    await this.deps.stateStore.setSystemSetting(IM_AUDIT_SETTING_KEY, next);
  }

  private patchStatus(channel: ImChannelConfig, patch: Partial<ImChannelRuntimeStatus>): void {
    const prev = this.runtimeStatuses.get(channel.id) ?? {
      channelId: channel.id,
      platform: channel.platform,
      connected: false,
      transport: channel.transport,
    };
    this.runtimeStatuses.set(channel.id, {
      ...prev,
      platform: channel.platform,
      transport: channel.transport,
      ...patch,
    });
  }

  async syncChannels(kernel: SuperWorkKernel): Promise<void> {
    if (this.deps.disableBackgroundSockets) return;
    const channels = await this.getChannels();
    const activeIds = new Set<string>();

    for (const ch of channels) {
      if (!ch.enabled || ch.transport === "webhook") {
        const old = this.workers.get(ch.id);
        if (old) {
          old.stop();
          this.workers.delete(ch.id);
        }
        this.patchStatus(ch, { connected: ch.enabled && ch.transport === "webhook" });
        continue;
      }

      activeIds.add(ch.id);
      const fp = JSON.stringify({
        p: ch.platform,
        t: ch.transport,
        b: ch.botToken,
        a: ch.appToken,
        id: ch.appId,
      });
      const existing = this.workers.get(ch.id);
      if (existing?.configFingerprint === fp) continue;
      if (existing) {
        existing.stop();
        this.workers.delete(ch.id);
      }

      if (ch.platform === "telegram" && ch.botToken?.trim()) {
        this.workers.set(ch.id, this.startTelegramPoller(kernel, ch, fp));
      } else if (ch.platform === "slack" && ch.appToken?.trim() && ch.botToken?.trim()) {
        this.workers.set(ch.id, this.startSlackSocketWorker(kernel, ch, fp));
      } else if (ch.platform === "feishu" && ch.appId?.trim() && ch.appToken?.trim()) {
        this.workers.set(ch.id, this.startFeishuWsWorker(kernel, ch, fp));
      }
    }

    for (const [id, worker] of this.workers.entries()) {
      if (!activeIds.has(id)) {
        worker.stop();
        this.workers.delete(id);
      }
    }
  }

  private startTelegramPoller(
    kernel: SuperWorkKernel,
    channel: ImChannelConfig,
    fingerprint: string,
  ): ActiveChannelWorker {
    let stopped = false;
    const abortCtrl = new AbortController();
    let offset = 0;

    void (async () => {
      while (!stopped) {
        try {
          const url = `https://api.telegram.org/bot${channel.botToken!.trim()}/getUpdates?timeout=15&offset=${offset}&allowed_updates=${encodeURIComponent(JSON.stringify(["message", "callback_query"]))}`;
          const res = await this.fetchImpl(url, { signal: abortCtrl.signal });
          const data = (await res.json()) as {
            ok?: boolean;
            description?: string;
            result?: Array<Record<string, unknown>>;
          };
          if (!res.ok || !data.ok) {
            throw new Error(data.description ?? `HTTP ${res.status}`);
          }
          this.patchStatus(channel, {
            connected: true,
            lastConnectedAt: nowIso(),
            lastError: undefined,
          });
          for (const upd of data.result ?? []) {
            const updId = Number(upd.update_id ?? 0);
            if (updId >= offset) offset = updId + 1;
            const extracted = await extractTelegramUpdate(
              channel.botToken!,
              upd,
              this.fetchImpl,
            );
            if (extracted) {
              const latestCh =
                (await this.getChannels()).find((c) => c.id === channel.id) ?? channel;
              await this.processNormalizedInbound(kernel, latestCh, extracted);
            }
          }
        } catch (err) {
          if (stopped) break;
          this.patchStatus(channel, {
            connected: false,
            lastError: err instanceof Error ? err.message : String(err),
          });
          await new Promise((r) => setTimeout(r, 3_500));
        }
      }
    })();

    return {
      configFingerprint: fingerprint,
      stop: () => {
        stopped = true;
        abortCtrl.abort();
      },
    };
  }

  private startSlackSocketWorker(
    kernel: SuperWorkKernel,
    channel: ImChannelConfig,
    fingerprint: string,
  ): ActiveChannelWorker {
    let stopped = false;
    let ws: WebSocket | null = null;

    const connectLoop = async () => {
      while (!stopped) {
        try {
          const wsUrl = await openSlackSocketUrl(channel.appToken!, this.fetchImpl);
          await new Promise<void>((resolveConn, rejectConn) => {
            ws = new WebSocket(wsUrl);
            ws.onopen = () => {
              this.patchStatus(channel, {
                connected: true,
                lastConnectedAt: nowIso(),
                lastError: undefined,
              });
            };
            ws.onmessage = (ev) => {
              try {
                const env = JSON.parse(String(ev.data)) as Record<string, unknown>;
                if (typeof env.envelope_id === "string") {
                  ws?.send(JSON.stringify({ envelope_id: env.envelope_id }));
                }
                if (env.type === "disconnect") {
                  ws?.close();
                  return;
                }
                const extracted = extractSlackSocketEnvelope(env);
                if (extracted) {
                  void this.getChannels().then((all) => {
                    const latest = all.find((c) => c.id === channel.id) ?? channel;
                    return this.processNormalizedInbound(kernel, latest, extracted);
                  });
                }
              } catch {
                // Ignore malformed frame
              }
            };
            ws.onerror = () => rejectConn(new Error("Slack Socket Mode WebSocket error"));
            ws.onclose = () => resolveConn();
          });
        } catch (err) {
          if (stopped) break;
          this.patchStatus(channel, {
            connected: false,
            lastError: err instanceof Error ? err.message : String(err),
          });
          await new Promise((r) => setTimeout(r, 4_000));
        }
      }
    };
    void connectLoop();

    return {
      configFingerprint: fingerprint,
      stop: () => {
        stopped = true;
        try {
          ws?.close();
        } catch {
          // Ignore
        }
      },
    };
  }

  private startFeishuWsWorker(
    kernel: SuperWorkKernel,
    channel: ImChannelConfig,
    fingerprint: string,
  ): ActiveChannelWorker {
    let stopped = false;
    let ws: WebSocket | null = null;

    const connectLoop = async () => {
      while (!stopped) {
        try {
          const epRes = await this.fetchImpl("https://open.feishu.cn/callback/ws/endpoint", {
            method: "POST",
            headers: { "Content-Type": "application/json", locale: "zh" },
            body: JSON.stringify({
              AppID: channel.appId!.trim(),
              AppSecret: channel.appToken!.trim(),
            }),
          });
          const epJson = (await epRes.json()) as {
            code?: number;
            msg?: string;
            data?: { URL?: string };
          };
          const wsUrl = epJson.data?.URL;
          if (!epRes.ok || !wsUrl) {
            throw new Error(epJson.msg ?? `Feishu WS endpoint HTTP ${epRes.status}`);
          }

          await new Promise<void>((resolveConn, rejectConn) => {
            ws = new WebSocket(wsUrl);
            ws.binaryType = "arraybuffer";
            ws.onopen = () => {
              this.patchStatus(channel, {
                connected: true,
                lastConnectedAt: nowIso(),
                lastError: undefined,
              });
            };
            ws.onmessage = (ev) => {
              try {
                const bytes =
                  ev.data instanceof ArrayBuffer
                    ? new Uint8Array(ev.data)
                    : new TextEncoder().encode(String(ev.data));
                const frame = decodeFeishuWsFrame(bytes);
                const msgType = frame.headers.find((h) => h.key === "type")?.value;
                if (frame.method === 0 && msgType === "ping") {
                  const pong = encodeFeishuWsFrame({
                    ...frame,
                    headers: frame.headers.map((h) =>
                      h.key === "type" ? { key: "type", value: "pong" } : h,
                    ),
                  });
                  ws?.send(pong);
                  return;
                }
                if (frame.method === 1 && frame.payload) {
                  // Immediate 200 ACK so Feishu does not retry
                  const ack = encodeFeishuWsFrame({
                    seqId: frame.seqId,
                    logId: frame.logId,
                    service: frame.service,
                    method: frame.method,
                    headers: frame.headers,
                    payload: new TextEncoder().encode(JSON.stringify({ code: 200 })),
                  });
                  ws?.send(ack);

                  const parsedJson = JSON.parse(new TextDecoder().decode(frame.payload));
                  const extracted = extractFeishuInboundPayload(parsedJson);
                  if (extracted) {
                    void this.getChannels().then((all) => {
                      const latest = all.find((c) => c.id === channel.id) ?? channel;
                      return this.processNormalizedInbound(kernel, latest, {
                        platform: "feishu",
                        ...extracted,
                      });
                    });
                  }
                }
              } catch {
                // Ignore malformed frame
              }
            };
            ws.onerror = () => rejectConn(new Error("Feishu WebSocket error"));
            ws.onclose = () => resolveConn();
          });
        } catch (err) {
          if (stopped) break;
          this.patchStatus(channel, {
            connected: false,
            lastError: err instanceof Error ? err.message : String(err),
          });
          await new Promise((r) => setTimeout(r, 4_000));
        }
      }
    };
    void connectLoop();

    return {
      configFingerprint: fingerprint,
      stop: () => {
        stopped = true;
        try {
          ws?.close();
        } catch {
          // Ignore
        }
      },
    };
  }

  /** Handles inbound HTTP webhook fallback for Feishu / Slack / Telegram (`challenge` + event routing). */
  async handleWebhookPayload(
    kernel: SuperWorkKernel,
    channelId: string,
    payload: Record<string, unknown>,
  ): Promise<{ challenge?: string; ok: boolean; detail?: string }> {
    if (typeof payload.challenge === "string") {
      return { ok: true, challenge: payload.challenge };
    }
    const channels = await this.getChannels();
    const channel = channels.find((c) => c.id === channelId);
    if (!channel || !channel.enabled) {
      return { ok: false, detail: "IM channel not found or disabled" };
    }

    let extracted: ExtractedImInboundEvent | null = null;
    if (channel.platform === "telegram") {
      extracted = await extractTelegramUpdate(channel.botToken ?? "", payload, this.fetchImpl);
    } else if (channel.platform === "feishu") {
      const fs = extractFeishuInboundPayload(payload);
      if (fs) extracted = { platform: "feishu", ...fs };
    } else if (channel.platform === "slack") {
      extracted = extractSlackSocketEnvelope({ type: "events_api", payload });
    }

    if (!extracted) {
      return { ok: true, detail: "Ignored non-message event" };
    }
    const res = await this.processNormalizedInbound(kernel, channel, extracted);
    return { ok: res.allowed, detail: res.detail };
  }

  /**
   * Core inbound execution router (`Q4` allowlist fence + `Q5` quote-reply & natural-language dispatch).
   */
  async processNormalizedInbound(
    kernel: SuperWorkKernel,
    channel: ImChannelConfig,
    inbound: ExtractedImInboundEvent,
  ): Promise<{
    allowed: boolean;
    action: string;
    ticketId?: string;
    inboxId?: string;
    replyMessageId?: string;
    detail?: string;
  }> {
    this.patchStatus(channel, { lastInboundAt: nowIso() });

    // Lookup contextual quote-reply binding (or button message binding)
    const replyLookupId = inbound.replyToMessageId ?? (inbound.callbackData ? inbound.messageId : undefined);
    const replyBinding = await this.findBinding(channel.platform, inbound.chatId, replyLookupId);
    const boundInbox = replyBinding?.inboxId
      ? await this.deps.stateStore.getInboxItem(replyBinding.inboxId)
      : null;
    const boundTicket = replyBinding?.ticketId
      ? await this.deps.stateStore.getTicket(replyBinding.ticketId)
      : boundInbox
        ? await this.deps.stateStore.getTicket(boundInbox.ticketId)
        : null;

    const decision = parseImInboundMessage({
      senderId: inbound.senderId,
      allowedSenderIds: channel.allowedSenderIds,
      text: inbound.text,
      hasImageAttachment: Boolean(inbound.imageBytes && inbound.imageBytes.length > 0),
      callbackData: inbound.callbackData,
      replyBinding,
      boundTicket,
      boundInbox,
    });

    if (!decision.allowed) {
      await this.appendAuditLog({
        id: newId("ima"),
        channelId: channel.id,
        platform: channel.platform,
        senderId: inbound.senderId,
        senderName: inbound.senderName,
        chatId: inbound.chatId,
        textExcerpt: (inbound.text || inbound.callbackData || "(image)").slice(0, 120),
        allowed: false,
        routedAction: "blocked_sender",
        detail: "Sender ID not in allowedSenderIds allowlist",
        timestamp: nowIso(),
      });
      return { allowed: false, action: "blocked_sender", detail: "Blocked unauthorized sender" };
    }

    this.lastAllowedChatByChannel.set(channel.id, inbound.chatId);

    if (decision.action === "ignored") {
      return { allowed: true, action: "ignored" };
    }

    // Stage optional screenshot attachment
    let stagedAttachments: ContextImageAttachment[] | undefined;
    if (inbound.imageBytes && inbound.imageBytes.length > 0) {
      const uploadDir = join(this.dataDir, "artifacts", "context_uploads");
      await mkdir(uploadDir, { recursive: true });
      const attId = newId("att");
      const ext = inbound.imageMimeType?.includes("png") ? "png" : "jpg";
      const filePath = join(uploadDir, `${attId}.${ext}`);
      await writeFile(filePath, inbound.imageBytes);
      stagedAttachments = [
        {
          id: attId,
          fileName: `im_upload.${ext}`,
          mimeType: inbound.imageMimeType ?? "image/jpeg",
          byteSize: inbound.imageBytes.length,
          storagePath: filePath,
          createdAt: nowIso(),
        },
      ];
    }

    let replyTitle = "Update";
    let replyBody = "";
    let boundOutTicketId: string | undefined = decision.ticketId;
    let boundOutInboxId: string | undefined = decision.inboxId;

    if (decision.action === "status") {
      const [tickets, inbox, repos] = await Promise.all([
        this.deps.stateStore.listTickets(),
        this.deps.stateStore.listInboxItems({ status: "pending" }),
        this.deps.stateStore.listRepos(),
      ]);
      const running = tickets.filter(
        (t) => !isTerminalTicketStatus(t.status) && !t.isEpic,
      );
      replyTitle = "Status Snapshot";
      replyBody = [
        `Projects: ${repos.length} · Active tasks: ${running.length} · Needs You: ${inbox.length}`,
        ...running.slice(0, 4).map((t) => `• [${t.status}] ${t.title} (${t.id})`),
        ...inbox.slice(0, 3).map((i) => `• [Pending ${i.kind}] ${i.title} (${i.id})`),
      ].join("\n");
    } else if (decision.action === "ask") {
      const [tickets, repos] = await Promise.all([
        this.deps.stateStore.listTickets(),
        this.deps.stateStore.listRepos(),
      ]);
      const activeCount = tickets.filter((t) => !isTerminalTicketStatus(t.status)).length;
      replyTitle = "Chief-of-Staff";
      replyBody = `Q: ${decision.promptText}\nActive queue has ${activeCount} non-terminal ticket(s) across ${repos.length} repo(s). Open Web Command Center (⌘K) for deep symbol traces.`;
    } else if (decision.action === "inbox_resolve" && decision.inboxId && decision.inboxDecision) {
      const res = await kernel.resolveInboxItem(
        decision.inboxId,
        decision.inboxDecision,
        decision.note,
        {
          expandMandate: decision.expandMandate,
          attachments: stagedAttachments,
        },
      );
      void kernel.tick();
      void kernel.flushOutbox();
      boundOutTicketId = res.ticket.id;
      boundOutInboxId = res.item.id;
      replyTitle = decision.inboxDecision === "approved" ? "Approved" : "Rejected";
      replyBody = `${res.item.title} -> ${res.item.status} (Ticket ${res.ticket.id}: ${res.ticket.status})`;
    } else if (decision.action === "live_steer" && decision.ticketId && decision.promptText) {
      const steered = await kernel.steerTicket(decision.ticketId, {
        instruction: decision.promptText,
        attachments: stagedAttachments,
      });
      void kernel.tick();
      boundOutTicketId = steered.id;
      replyTitle = "Live Steer Applied";
      replyBody = `Redirected ${steered.title} (${steered.id}):\n"${decision.promptText}"`;
    } else if (decision.action === "rework" && decision.ticketId && decision.promptText) {
      const target = await this.deps.stateStore.getTicket(decision.ticketId);
      if (target && target.status === "outbox_pending") {
        const rw = await kernel.submitTicketReviewComments(target.id, {
          mode: "request_changes",
          summaryNote: `[IM Rework]: ${decision.promptText}`,
          comments: [],
        });
        boundOutTicketId = rw.ticket.id;
        replyTitle = "Rework Dispatched";
        replyBody = `Re-queued ${rw.ticket.title} (${rw.ticket.id}) for changes:\n"${decision.promptText}"`;
      } else {
        const updated = await kernel.sendThreadMessage(decision.ticketId, decision.promptText);
        boundOutTicketId = updated.id;
        replyTitle = "Follow-Up Queued";
        replyBody = `Updated ${updated.title} (${updated.id}).`;
      }
      void kernel.tick();
    } else if (decision.action === "intake" && decision.promptText) {
      const targetRepoId = channel.defaultRepoId?.trim() || ALL_PROJECTS_SCOPE_ID;
      const intakeRes = await kernel.intakeRequirement({
        repoId: targetRepoId,
        requirement: decision.promptText,
        attachments: stagedAttachments,
      });
      void kernel.tick();
      const primaryTicket = intakeRes.epic ?? intakeRes.ticket;
      boundOutTicketId = primaryTicket?.id;
      replyTitle =
        intakeRes.route === "epic_dag" ? "Cross-Repo / Multi-Step Plan Started" : "Task Started";
      replyBody = primaryTicket
        ? `${primaryTicket.title} (${primaryTicket.id})\nRoute: ${intakeRes.route} · Quote-reply to this message anytime to steer.`
        : `Dispatched (${intakeRes.route}).`;
    }

    await this.appendAuditLog({
      id: newId("ima"),
      channelId: channel.id,
      platform: channel.platform,
      senderId: inbound.senderId,
      senderName: inbound.senderName,
      chatId: inbound.chatId,
      textExcerpt: (inbound.text || inbound.callbackData || "(image)").slice(0, 120),
      allowed: true,
      routedAction: decision.action,
      ticketId: boundOutTicketId,
      inboxId: boundOutInboxId,
      timestamp: nowIso(),
    });

    let replyMessageId: string | undefined;
    if (replyBody) {
      try {
        const sent = await this.sendChannelCard({
          channel,
          targetChatId: inbound.chatId,
          title: replyTitle,
          body: replyBody,
          replyToMessageId: inbound.messageId,
          colorTemplate: "indigo",
        });
        replyMessageId = sent.messageId;
        if (boundOutTicketId || boundOutInboxId) {
          await this.recordBinding({
            key: buildImBindingKey(channel.platform, inbound.chatId, sent.messageId),
            channelId: channel.id,
            platform: channel.platform,
            chatId: inbound.chatId,
            messageId: sent.messageId,
            ticketId: boundOutTicketId,
            inboxId: boundOutInboxId,
            createdAt: nowIso(),
          });
        }
      } catch {
        // Non-fatal in test/offline mode
      }
    }

    return {
      allowed: true,
      action: decision.action,
      ticketId: boundOutTicketId,
      inboxId: boundOutInboxId,
      replyMessageId,
      detail: replyBody,
    };
  }

  private async loadLatestScreenshotBytes(ticketId?: string): Promise<Uint8Array | undefined> {
    if (!ticketId || !this.deps.artifactStore.readBinarySpill) return undefined;
    try {
      const artifacts = await this.deps.stateStore.listArtifacts(ticketId);
      const pngArt = [...artifacts]
        .reverse()
        .find(
          (a) =>
            a.kind === "visual_diff" ||
            a.kind === "screenshot" ||
            a.storageUri.toLowerCase().endsWith(".png"),
        );
      if (!pngArt) return undefined;
      return await this.deps.artifactStore.readBinarySpill(pngArt.storageUri);
    } catch {
      return undefined;
    }
  }

  private async handleKernelOutboundEvent(
    _kernel: SuperWorkKernel,
    event: KernelEvent,
  ): Promise<void> {
    const channels = (await this.getChannels()).filter((c) => c.enabled);
    if (channels.length === 0) return;

    for (const ch of channels) {
      const milestone = classifyHighSnrImPush(event, ch);
      if (!milestone) continue;

      const targetChatId =
        ch.defaultTargetId?.trim() || this.lastAllowedChatByChannel.get(ch.id);
      if (!targetChatId) continue;

      let dedupeKey = "";
      let title = "";
      let body = "";
      let ticketId: string | undefined;
      let inboxId: string | undefined;
      let barrierGroupId: string | undefined;
      let buttons: OutboundImButton[] | undefined;
      let colorTemplate: "indigo" | "green" | "red" | "orange" = "indigo";

      if (milestone === "needs_you" && event.type === "inbox_created") {
        dedupeKey = `${ch.id}:inbox:${event.item.id}`;
        ticketId = event.item.ticketId;
        inboxId = event.item.id;
        barrierGroupId = event.item.contextPayload?.barrierGroupId as string | undefined;
        title = `Needs You · ${event.item.title}`;
        body = `${event.item.summary.slice(0, 320)}\n\n💡 Quote-reply to answer/rework, or tap below:`;
        colorTemplate = "orange";
        buttons = [
          { label: "Approve / 批准", callbackData: `approve:${event.item.id}`, primary: true },
          ...(event.item.contextPayload?.canExpandMandate === true
            ? [{ label: "Expand Scope / 扩权", callbackData: `expand:${event.item.id}` }]
            : []),
          { label: "Reject / 驳回", callbackData: `reject:${event.item.id}`, danger: true },
        ];
      } else if (milestone === "delivered" && event.type === "outbox_sent") {
        dedupeKey = `${ch.id}:sent:${event.entry.id}`;
        ticketId = event.entry.ticketId;
        const ticket = await this.deps.stateStore.getTicket(ticketId);
        barrierGroupId = ticket?.barrierGroupId;
        const prUrl =
          typeof event.entry.resultPayload?.prUrl === "string"
            ? event.entry.resultPayload.prUrl
            : undefined;
        title = `Delivered · ${ticket?.title ?? ticketId}`;
        body = prUrl
          ? `PR/MR ready: ${prUrl}`
          : `Merged cleanly via ${event.entry.action}.`;
        colorTemplate = "green";
      } else if (milestone === "blocked" && event.type === "ticket_updated") {
        dedupeKey = `${ch.id}:blocked:${event.ticket.id}:${event.ticket.updatedAt}`;
        ticketId = event.ticket.id;
        barrierGroupId = event.ticket.barrierGroupId;
        title = `Blocked · ${event.ticket.title}`;
        body = event.ticket.errorMessage ?? "Task failed verification / halted.";
        colorTemplate = "red";
      }

      if (!dedupeKey || this.notifiedEventKeys.has(dedupeKey)) continue;
      this.notifiedEventKeys.add(dedupeKey);

      const imageBytes = ch.attachPreviewScreenshot
        ? await this.loadLatestScreenshotBytes(ticketId)
        : undefined;

      try {
        const sent = await this.sendChannelCard({
          channel: ch,
          targetChatId,
          title,
          body,
          buttons,
          imageBytes,
          colorTemplate,
        });
        this.patchStatus(ch, { lastOutboundAt: nowIso() });
        await this.recordBinding({
          key: buildImBindingKey(ch.platform, targetChatId, sent.messageId),
          channelId: ch.id,
          platform: ch.platform,
          chatId: targetChatId,
          messageId: sent.messageId,
          ticketId,
          inboxId,
          barrierGroupId,
          createdAt: nowIso(),
        });
      } catch (err) {
        this.patchStatus(ch, {
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  async sendChannelCard(input: {
    channel: ImChannelConfig;
    targetChatId: string;
    title: string;
    body: string;
    replyToMessageId?: string;
    buttons?: OutboundImButton[];
    imageBytes?: Uint8Array;
    colorTemplate?: "indigo" | "green" | "red" | "orange";
  }): Promise<{ messageId: string }> {
    const { channel } = input;
    if (channel.platform === "telegram") {
      if (!channel.botToken?.trim()) throw new Error("Telegram botToken missing");
      return sendTelegramCardMessage({
        botToken: channel.botToken,
        chatId: input.targetChatId,
        title: input.title,
        body: input.body,
        replyToMessageId: input.replyToMessageId,
        buttons: input.buttons,
        imageBytes: input.imageBytes,
        fetchImpl: this.fetchImpl,
      });
    }
    if (channel.platform === "feishu") {
      if (!channel.appId?.trim() || !channel.appToken?.trim()) {
        throw new Error("Feishu appId / appSecret missing");
      }
      return sendFeishuInteractiveMessage({
        appId: channel.appId,
        appSecret: channel.appToken,
        receiveId: input.targetChatId,
        title: input.title,
        markdownBody: input.body,
        colorTemplate: input.colorTemplate,
        buttons: input.buttons,
        imageBytes: input.imageBytes,
        fetchImpl: this.fetchImpl,
      });
    }
    if (!channel.botToken?.trim()) throw new Error("Slack botToken missing");
    return sendSlackCardMessage({
      botToken: channel.botToken,
      channelId: input.targetChatId,
      title: input.title,
      body: input.body,
      threadTs: input.replyToMessageId,
      buttons: input.buttons,
      fetchImpl: this.fetchImpl,
    });
  }
}
