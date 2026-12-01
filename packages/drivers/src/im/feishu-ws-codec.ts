// v2.0.0 Zero-Dependency Feishu / Lark Long-Connection (`pbbp2.Frame` Protobuf over WebSocket) & REST Card Adapter.

export interface FeishuWsHeader {
  key: string;
  value: string;
}

export interface FeishuWsFrame {
  seqId: bigint;
  logId: bigint;
  service: number;
  method: number; // 0 = Control (ping/pong), 1 = Data (event / card callback)
  headers: FeishuWsHeader[];
  payloadEncoding?: string;
  payloadType?: string;
  payload?: Uint8Array;
}

function writeVarint(out: number[], value: bigint | number): void {
  let v = typeof value === "bigint" ? value : BigInt(value >>> 0);
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
}

function readVarint(buf: Uint8Array, offset: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return [result, pos];
    }
    shift += 7n;
    if (shift > 70n) break;
  }
  return [result, pos];
}

function writeBytesField(out: number[], fieldNo: number, bytes: Uint8Array): void {
  writeVarint(out, (fieldNo << 3) | 2);
  writeVarint(out, bytes.length);
  for (const b of bytes) out.push(b);
}

function writeStringField(out: number[], fieldNo: number, str: string): void {
  writeBytesField(out, fieldNo, new TextEncoder().encode(str));
}

/** Encodes a Feishu `pbbp2.Frame` binary protobuf packet for WebSocket transmission. */
export function encodeFeishuWsFrame(frame: FeishuWsFrame): Uint8Array {
  const out: number[] = [];
  // 1: SeqID (uint64), 2: LogID (uint64), 3: service (int32), 4: method (int32)
  writeVarint(out, (1 << 3) | 0);
  writeVarint(out, frame.seqId);
  writeVarint(out, (2 << 3) | 0);
  writeVarint(out, frame.logId);
  writeVarint(out, (3 << 3) | 0);
  writeVarint(out, frame.service);
  writeVarint(out, (4 << 3) | 0);
  writeVarint(out, frame.method);

  // 5: repeated Header { 1: key, 2: value }
  for (const h of frame.headers) {
    const sub: number[] = [];
    writeStringField(sub, 1, h.key);
    writeStringField(sub, 2, h.value);
    writeBytesField(out, 5, new Uint8Array(sub));
  }

  if (frame.payloadEncoding) writeStringField(out, 6, frame.payloadEncoding);
  if (frame.payloadType) writeStringField(out, 7, frame.payloadType);
  if (frame.payload && frame.payload.length > 0) writeBytesField(out, 8, frame.payload);

  return new Uint8Array(out);
}

/** Decodes a Feishu `pbbp2.Frame` binary protobuf packet received from WebSocket. */
export function decodeFeishuWsFrame(buf: Uint8Array): FeishuWsFrame {
  let pos = 0;
  const frame: FeishuWsFrame = {
    seqId: 0n,
    logId: 0n,
    service: 0,
    method: 0,
    headers: [],
  };
  const decoder = new TextDecoder();

  while (pos < buf.length) {
    const [tag, nextPos] = readVarint(buf, pos);
    pos = nextPos;
    const fieldNo = Number(tag >> 3n);
    const wireType = Number(tag & 0x7n);

    if (wireType === 0) {
      const [val, afterVal] = readVarint(buf, pos);
      pos = afterVal;
      if (fieldNo === 1) frame.seqId = val;
      else if (fieldNo === 2) frame.logId = val;
      else if (fieldNo === 3) frame.service = Number(val);
      else if (fieldNo === 4) frame.method = Number(val);
    } else if (wireType === 2) {
      const [lenBig, afterLen] = readVarint(buf, pos);
      const len = Number(lenBig);
      const slice = buf.subarray(afterLen, afterLen + len);
      pos = afterLen + len;
      if (fieldNo === 5) {
        let hPos = 0;
        let key = "";
        let value = "";
        while (hPos < slice.length) {
          const [hTag, hNext] = readVarint(slice, hPos);
          hPos = hNext;
          const hField = Number(hTag >> 3n);
          const hWire = Number(hTag & 0x7n);
          if (hWire === 2) {
            const [hLenBig, hAfterLen] = readVarint(slice, hPos);
            const hLen = Number(hLenBig);
            const hBytes = slice.subarray(hAfterLen, hAfterLen + hLen);
            hPos = hAfterLen + hLen;
            if (hField === 1) key = decoder.decode(hBytes);
            else if (hField === 2) value = decoder.decode(hBytes);
          } else if (hWire === 0) {
            const [, hAfter] = readVarint(slice, hPos);
            hPos = hAfter;
          } else {
            break;
          }
        }
        frame.headers.push({ key, value });
      } else if (fieldNo === 6) {
        frame.payloadEncoding = decoder.decode(slice);
      } else if (fieldNo === 7) {
        frame.payloadType = decoder.decode(slice);
      } else if (fieldNo === 8) {
        frame.payload = slice;
      }
    } else {
      break;
    }
  }

  return frame;
}

export interface ExtractedFeishuInbound {
  senderId: string;
  chatId: string;
  messageId: string;
  replyToMessageId?: string;
  text: string;
  callbackData?: string;
}

/** Parses Feishu v2.0 `im.message.receive_v1` or `card.action.trigger` JSON payload. */
export function extractFeishuInboundPayload(rawJson: unknown): ExtractedFeishuInbound | null {
  if (!rawJson || typeof rawJson !== "object") return null;
  const obj = rawJson as Record<string, unknown>;
  const header = (obj.header ?? {}) as Record<string, unknown>;
  const eventType = String(header.event_type ?? obj.type ?? "");
  const event = (obj.event ?? obj) as Record<string, unknown>;

  if (eventType === "card.action.trigger" || event.action) {
    const operator = (event.operator ?? {}) as Record<string, unknown>;
    const action = (event.action ?? {}) as Record<string, unknown>;
    const val = (action.value ?? {}) as Record<string, unknown>;
    const ctx = (event.context ?? {}) as Record<string, unknown>;
    const senderId = String(operator.open_id ?? operator.user_id ?? "");
    const callbackData = typeof val.callbackData === "string" ? val.callbackData : undefined;
    if (!senderId || !callbackData) return null;
    return {
      senderId,
      chatId: String(ctx.open_chat_id ?? senderId),
      messageId: String(ctx.open_message_id ?? `cb_${Date.now()}`),
      text: "",
      callbackData,
    };
  }

  if (eventType === "im.message.receive_v1" || event.message) {
    const sender = (event.sender ?? {}) as Record<string, unknown>;
    const senderIdObj = (sender.sender_id ?? {}) as Record<string, unknown>;
    const msg = (event.message ?? {}) as Record<string, unknown>;
    const senderId = String(senderIdObj.open_id ?? senderIdObj.user_id ?? "");
    const chatId = String(msg.chat_id ?? senderId);
    const messageId = String(msg.message_id ?? "");
    const parentId = typeof msg.parent_id === "string" && msg.parent_id ? msg.parent_id : undefined;

    let text = "";
    if (typeof msg.content === "string") {
      try {
        const parsed = JSON.parse(msg.content) as { text?: string };
        text = (parsed.text ?? "").replace(/@_user_\d+\s*/g, "").trim();
      } catch {
        text = msg.content.trim();
      }
    }
    if (!senderId || !messageId) return null;
    return {
      senderId,
      chatId,
      messageId,
      replyToMessageId: parentId,
      text,
    };
  }

  return null;
}

export async function fetchFeishuTenantToken(
  appId: string,
  appSecret: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: appId.trim(), app_secret: appSecret.trim() }),
  });
  const data = (await res.json()) as { code?: number; msg?: string; tenant_access_token?: string };
  if (!res.ok || data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`Feishu auth failed: ${data.msg ?? res.status}`);
  }
  return data.tenant_access_token;
}

export async function sendFeishuInteractiveMessage(input: {
  appId: string;
  appSecret: string;
  receiveId: string;
  title: string;
  markdownBody: string;
  colorTemplate?: "indigo" | "green" | "red" | "orange";
  buttons?: Array<{ label: string; callbackData: string; primary?: boolean; danger?: boolean }>;
  imageBytes?: Uint8Array;
  fetchImpl?: typeof fetch;
}): Promise<{ messageId: string }> {
  const fetchFn = input.fetchImpl ?? fetch;
  const token = await fetchFeishuTenantToken(input.appId, input.appSecret, fetchFn);
  const receiveIdType = input.receiveId.startsWith("oc_") ? "chat_id" : "open_id";

  let imageKey: string | undefined;
  if (input.imageBytes && input.imageBytes.length > 0) {
    try {
      const form = new FormData();
      form.append("image_type", "message");
      form.append("image", new Blob([Buffer.from(input.imageBytes)], { type: "image/png" }), "preview.png");
      const imgRes = await fetchFn("https://open.feishu.cn/open-apis/im/v1/images", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const imgJson = (await imgRes.json()) as { data?: { image_key?: string } };
      imageKey = imgJson.data?.image_key;
    } catch {
      // Non-fatal; still deliver card text
    }
  }

  const elements: Array<Record<string, unknown>> = [
    { tag: "markdown", content: input.markdownBody },
  ];
  if (imageKey) {
    elements.push({
      tag: "img",
      img_key: imageKey,
      alt: { tag: "plain_text", content: "Live Preview Screenshot" },
    });
  }
  if (input.buttons && input.buttons.length > 0) {
    elements.push({
      tag: "action",
      actions: input.buttons.map((b) => ({
        tag: "button",
        text: { tag: "plain_text", content: b.label },
        type: b.danger ? "danger" : b.primary ? "primary" : "default",
        value: { callbackData: b.callbackData },
      })),
    });
  }

  const card = {
    header: {
      template: input.colorTemplate ?? "indigo",
      title: { tag: "plain_text", content: `[super-work] ${input.title}` },
    },
    elements,
  };

  const msgRes = await fetchFn(
    `https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        receive_id: input.receiveId,
        msg_type: "interactive",
        content: JSON.stringify(card),
      }),
    },
  );
  const msgJson = (await msgRes.json()) as { code?: number; msg?: string; data?: { message_id?: string } };
  if (!msgRes.ok || (msgJson.code !== undefined && msgJson.code !== 0)) {
    throw new Error(`Feishu send failed: ${msgJson.msg ?? msgRes.status}`);
  }
  return { messageId: msgJson.data?.message_id ?? `fs_${Date.now()}` };
}
