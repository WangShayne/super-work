// v2.0.0 Zero-SDK Telegram Bot (`getUpdates` Long-Polling) & Slack Socket Mode Adapters.

export interface OutboundImButton {
  label: string;
  callbackData: string;
  primary?: boolean;
  danger?: boolean;
}

export interface ExtractedImInboundEvent {
  platform: "telegram" | "feishu" | "slack";
  senderId: string;
  senderName?: string;
  chatId: string;
  messageId: string;
  replyToMessageId?: string;
  text: string;
  callbackData?: string;
  callbackQueryId?: string;
  imageBytes?: Uint8Array;
  imageMimeType?: string;
}

// ============================================================================
// Telegram Bot REST + Long-Polling Helpers
// ============================================================================

export async function sendTelegramCardMessage(input: {
  botToken: string;
  chatId: string;
  title: string;
  body: string;
  replyToMessageId?: string;
  buttons?: OutboundImButton[];
  imageBytes?: Uint8Array;
  fetchImpl?: typeof fetch;
}): Promise<{ messageId: string }> {
  const fetchFn = input.fetchImpl ?? fetch;
  const baseUrl = `https://api.telegram.org/bot${input.botToken.trim()}`;
  const fullCaption = `*${escapeTelegramMarkdown(input.title)}*\n${escapeTelegramMarkdown(input.body)}`.slice(
    0,
    input.imageBytes ? 1000 : 3900,
  );
  const replyMarkup =
    input.buttons && input.buttons.length > 0
      ? {
          inline_keyboard: [
            input.buttons.map((b) => ({
              text: b.label,
              callback_data: b.callbackData.slice(0, 64),
            })),
          ],
        }
      : undefined;

  if (input.imageBytes && input.imageBytes.length > 0) {
    const form = new FormData();
    form.append("chat_id", input.chatId);
    form.append("caption", `[super-work] ${input.title}\n${input.body}`.slice(0, 1000));
    form.append(
      "photo",
      new Blob([Buffer.from(input.imageBytes)], { type: "image/png" }),
      "preview.png",
    );
    if (input.replyToMessageId && /^\d+$/.test(input.replyToMessageId)) {
      form.append("reply_to_message_id", input.replyToMessageId);
    }
    if (replyMarkup) {
      form.append("reply_markup", JSON.stringify(replyMarkup));
    }
    const res = await fetchFn(`${baseUrl}/sendPhoto`, { method: "POST", body: form });
    const data = (await res.json()) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    };
    if (!res.ok || !data.ok) {
      throw new Error(`Telegram sendPhoto failed: ${data.description ?? res.status}`);
    }
    return { messageId: String(data.result?.message_id ?? Date.now()) };
  }

  const res = await fetchFn(`${baseUrl}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: input.chatId,
      text: fullCaption,
      parse_mode: "MarkdownV2",
      ...(input.replyToMessageId && /^\d+$/.test(input.replyToMessageId)
        ? { reply_to_message_id: Number(input.replyToMessageId) }
        : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    description?: string;
    result?: { message_id?: number };
  };
  if (!res.ok || !data.ok) {
    // Fallback without MarkdownV2 if special chars rejected
    const plainRes = await fetchFn(`${baseUrl}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: input.chatId,
        text: `[super-work] ${input.title}\n${input.body}`.slice(0, 3900),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    const plainData = (await plainRes.json()) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    };
    if (!plainRes.ok || !plainData.ok) {
      throw new Error(`Telegram sendMessage failed: ${plainData.description ?? plainRes.status}`);
    }
    return { messageId: String(plainData.result?.message_id ?? Date.now()) };
  }
  return { messageId: String(data.result?.message_id ?? Date.now()) };
}

function escapeTelegramMarkdown(text: string): string {
  return text.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
}

export async function downloadTelegramPhotoBytes(
  botToken: string,
  fileId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array | undefined> {
  try {
    const baseUrl = `https://api.telegram.org/bot${botToken.trim()}`;
    const infoRes = await fetchImpl(`${baseUrl}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const info = (await infoRes.json()) as { ok?: boolean; result?: { file_path?: string } };
    if (!info.ok || !info.result?.file_path) return undefined;
    const binRes = await fetchImpl(
      `https://api.telegram.org/file/bot${botToken.trim()}/${info.result.file_path}`,
    );
    if (!binRes.ok) return undefined;
    return new Uint8Array(await binRes.arrayBuffer());
  } catch {
    return undefined;
  }
}

export async function extractTelegramUpdate(
  botToken: string,
  update: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<ExtractedImInboundEvent | null> {
  if (update.callback_query && typeof update.callback_query === "object") {
    const cq = update.callback_query as Record<string, unknown>;
    const from = (cq.from ?? {}) as Record<string, unknown>;
    const msg = (cq.message ?? {}) as Record<string, unknown>;
    const chat = (msg.chat ?? {}) as Record<string, unknown>;
    const senderId = String(from.id ?? "");
    const chatId = String(chat.id ?? senderId);
    const messageId = String(msg.message_id ?? "");
    const callbackData = typeof cq.data === "string" ? cq.data : undefined;
    if (!senderId || !callbackData) return null;

    // Best-effort ack callback spinner
    if (cq.id) {
      void fetchImpl(`https://api.telegram.org/bot${botToken.trim()}/answerCallbackQuery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_query_id: String(cq.id) }),
      }).catch(() => {});
    }

    return {
      platform: "telegram",
      senderId,
      senderName: typeof from.username === "string" ? from.username : String(from.first_name ?? ""),
      chatId,
      messageId,
      text: "",
      callbackData,
      callbackQueryId: cq.id ? String(cq.id) : undefined,
    };
  }

  const msg = (update.message ?? update.edited_message) as Record<string, unknown> | undefined;
  if (!msg || typeof msg !== "object") return null;
  const from = (msg.from ?? {}) as Record<string, unknown>;
  if (from.is_bot === true) return null;
  const chat = (msg.chat ?? {}) as Record<string, unknown>;
  const replyMsg = (msg.reply_to_message ?? undefined) as Record<string, unknown> | undefined;

  const senderId = String(from.id ?? "");
  const chatId = String(chat.id ?? senderId);
  const messageId = String(msg.message_id ?? "");
  const text = String(msg.text ?? msg.caption ?? "").trim();
  if (!senderId || !messageId) return null;

  let imageBytes: Uint8Array | undefined;
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1] as { file_id?: string };
    if (largest?.file_id) {
      imageBytes = await downloadTelegramPhotoBytes(botToken, largest.file_id, fetchImpl);
    }
  }

  return {
    platform: "telegram",
    senderId,
    senderName: typeof from.username === "string" ? from.username : String(from.first_name ?? ""),
    chatId,
    messageId,
    replyToMessageId: replyMsg?.message_id ? String(replyMsg.message_id) : undefined,
    text,
    imageBytes,
    imageMimeType: imageBytes ? "image/jpeg" : undefined,
  };
}

// ============================================================================
// Slack Socket Mode + Block Kit Helpers
// ============================================================================

export async function openSlackSocketUrl(
  appToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl("https://slack.com/api/apps.connections.open", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${appToken.trim()}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
  const data = (await res.json()) as { ok?: boolean; error?: string; url?: string };
  if (!res.ok || !data.ok || !data.url) {
    throw new Error(`Slack apps.connections.open failed: ${data.error ?? res.status}`);
  }
  return data.url;
}

export async function sendSlackCardMessage(input: {
  botToken: string;
  channelId: string;
  title: string;
  body: string;
  threadTs?: string;
  buttons?: OutboundImButton[];
  fetchImpl?: typeof fetch;
}): Promise<{ messageId: string }> {
  const fetchFn = input.fetchImpl ?? fetch;
  const blocks: Array<Record<string, unknown>> = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*[super-work] ${input.title}*\n${input.body}`.slice(0, 2900),
      },
    },
  ];
  if (input.buttons && input.buttons.length > 0) {
    blocks.push({
      type: "actions",
      elements: input.buttons.map((b, idx) => ({
        type: "button",
        action_id: `sw_btn_${idx}_${Date.now()}`,
        text: { type: "plain_text", text: b.label },
        value: b.callbackData,
        ...(b.danger ? { style: "danger" } : b.primary ? { style: "primary" } : {}),
      })),
    });
  }

  const res = await fetchFn("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.botToken.trim()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      channel: input.channelId,
      text: `[super-work] ${input.title}\n${input.body}`.slice(0, 2900),
      blocks,
      ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
    }),
  });
  const data = (await res.json()) as { ok?: boolean; error?: string; ts?: string };
  if (!res.ok || !data.ok) {
    throw new Error(`Slack chat.postMessage failed: ${data.error ?? res.status}`);
  }
  return { messageId: data.ts ?? String(Date.now()) };
}

export function extractSlackSocketEnvelope(
  envelope: Record<string, unknown>,
): ExtractedImInboundEvent | null {
  const type = String(envelope.type ?? "");
  const payload = (envelope.payload ?? envelope) as Record<string, unknown>;

  if (type === "interactive" || payload.type === "block_actions") {
    const user = (payload.user ?? {}) as Record<string, unknown>;
    const channel = (payload.channel ?? {}) as Record<string, unknown>;
    const container = (payload.container ?? {}) as Record<string, unknown>;
    const actions = Array.isArray(payload.actions) ? payload.actions : [];
    const first = (actions[0] ?? {}) as Record<string, unknown>;
    const senderId = String(user.id ?? "");
    const callbackData = typeof first.value === "string" ? first.value : undefined;
    if (!senderId || !callbackData) return null;
    return {
      platform: "slack",
      senderId,
      senderName: typeof user.username === "string" ? user.username : undefined,
      chatId: String(channel.id ?? ""),
      messageId: String(container.message_ts ?? `slk_${Date.now()}`),
      text: "",
      callbackData,
    };
  }

  const ev = (payload.event ?? undefined) as Record<string, unknown> | undefined;
  if (!ev || typeof ev !== "object") return null;
  if (ev.bot_id || ev.subtype === "bot_message") return null;
  const evType = String(ev.type ?? "");
  if (evType !== "message" && evType !== "app_mention") return null;

  const senderId = String(ev.user ?? "");
  const chatId = String(ev.channel ?? "");
  const messageId = String(ev.ts ?? "");
  const threadTs =
    typeof ev.thread_ts === "string" && ev.thread_ts !== messageId ? ev.thread_ts : undefined;
  const text = String(ev.text ?? "").replace(/<@[A-Z0-9]+>\s*/g, "").trim();
  if (!senderId || !chatId || !messageId) return null;

  return {
    platform: "slack",
    senderId,
    chatId,
    messageId,
    replyToMessageId: threadTs,
    text,
  };
}
