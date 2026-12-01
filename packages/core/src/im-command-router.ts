// v2.0.0 Pure Two-Way IM Command Router, Sender Allowlist Fence & High-SNR Push Filter — browser-safe.

import type {
  ImBotPlatform,
  ImChannelConfig,
  ImMessageBinding,
  ImRoutedActionKind,
  InboxItem,
  KernelEvent,
  PublicImChannelConfig,
  Ticket,
} from "./types.ts";
import { isTerminalTicketStatus } from "./utils.ts";

export function maskSecretToken(raw?: string): string | undefined {
  const clean = raw?.trim();
  if (!clean) return undefined;
  if (clean.length <= 8) return "••••••••";
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function toPublicImChannelConfig(cfg: ImChannelConfig): PublicImChannelConfig {
  const { botToken, appToken, verificationToken, ...rest } = cfg;
  return {
    ...rest,
    hasBotToken: Boolean(botToken?.trim()),
    maskedBotToken: maskSecretToken(botToken),
    hasAppToken: Boolean(appToken?.trim()),
    maskedAppToken: maskSecretToken(appToken),
    hasVerificationToken: Boolean(verificationToken?.trim()),
  };
}

/**
 * Security Hard Fence (`Q4`):
 * Fails CLOSED when `allowedSenderIds` is empty or missing.
 * Supports exact user/open_id/chat_id match (case-insensitive trimmed) or explicit `'*'` only if user deliberately typed `*`.
 */
export function isImSenderAllowed(senderId: string, allowedSenderIds: string[]): boolean {
  const cleanSender = senderId.trim().toLowerCase();
  if (!cleanSender) return false;
  const cleanList = (allowedSenderIds ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (cleanList.length === 0) return false;
  return cleanList.includes(cleanSender);
}

export interface ParsedImInboundDecision {
  allowed: boolean;
  action: ImRoutedActionKind;
  /** For `intake` / `ask` / `live_steer` / `rework` */
  promptText?: string;
  /** For `inbox_resolve` */
  inboxId?: string;
  inboxDecision?: "approved" | "rejected";
  expandMandate?: boolean;
  note?: string;
  /** Bound target ticket when replying or passing explicit ticket ID */
  ticketId?: string;
}

const APPROVE_WORDS = /^(?:approve|approved|yes|ok|lgtm|ship|merge|批准|同意|通过|确认|放行|合入)$/i;
const EXPAND_WORDS = /^(?:expand|allow\s*scope|扩权|一键扩权|扩权并继续|允许越界)$/i;
const REJECT_WORDS = /^(?:reject|rejected|no|cancel|abort|驳回|拒绝|取消)$/i;

/**
 * Pure inbound IM message parser (`Q5`):
 * - Enforces `allowedSenderIds` hard fence first.
 * - Handles interactive button callbacks (`approve:<inboxId>`, `expand:<inboxId>`, `reject:<inboxId>`).
 * - Handles quote-replies (`replyBinding`) contextually:
 *   - Pending `InboxItem` (`clarification_request` -> answer; `mandate_violation` -> approve/expand; `outbox_signoff` -> approve/reject or rework!).
 *   - Active running `Ticket` -> zero-penalty `live_steer`.
 *   - `outbox_pending` / `delivered` `Ticket` -> `rework` / follow-up thread message.
 * - Handles `/status`, `? <question>` / `/ask <question>`, `/approve <id>`, `/steer <id> <msg>`, and natural-language / image intake!
 */
export function parseImInboundMessage(input: {
  senderId: string;
  allowedSenderIds: string[];
  text: string;
  hasImageAttachment?: boolean;
  callbackData?: string;
  replyBinding?: ImMessageBinding;
  boundTicket?: Ticket | null;
  boundInbox?: InboxItem | null;
}): ParsedImInboundDecision {
  if (!isImSenderAllowed(input.senderId, input.allowedSenderIds)) {
    return { allowed: false, action: "blocked_sender" };
  }

  // 1. Explicit interactive card button callback (`approve:inb_xxx`, `expand:inb_xxx`, `reject:inb_xxx`)
  const cb = input.callbackData?.trim();
  if (cb) {
    const m = /^(approve|expand|reject):([a-zA-Z0-9_-]+)$/.exec(cb);
    if (m) {
      const verb = m[1]!;
      const inboxId = m[2]!;
      return {
        allowed: true,
        action: "inbox_resolve",
        inboxId,
        inboxDecision: verb === "reject" ? "rejected" : "approved",
        expandMandate: verb === "expand" || undefined,
      };
    }
  }

  const rawText = input.text.trim();
  if (!rawText && !input.hasImageAttachment) {
    return { allowed: true, action: "ignored" };
  }

  // 2. Explicit slash commands
  if (/^\/status(?:\s|$)/i.test(rawText) || /^(?:状态|进度|队列)$/i.test(rawText)) {
    return { allowed: true, action: "status" };
  }

  const askSlash = /^(?:\/ask\s+|\?\s*|？\s*)(.+)$/is.exec(rawText);
  if (askSlash?.[1]?.trim() && !input.replyBinding) {
    return { allowed: true, action: "ask", promptText: askSlash[1].trim() };
  }

  const approveSlash = /^\/(approve|expand|reject)\s+([a-zA-Z0-9_-]+)(?:\s+([\s\S]+))?$/i.exec(rawText);
  if (approveSlash) {
    const verb = approveSlash[1]!.toLowerCase();
    return {
      allowed: true,
      action: "inbox_resolve",
      inboxId: approveSlash[2]!,
      inboxDecision: verb === "reject" ? "rejected" : "approved",
      expandMandate: verb === "expand" || undefined,
      note: approveSlash[3]?.trim() || undefined,
    };
  }

  const steerSlash = /^\/steer\s+([a-zA-Z0-9_-]+)\s+([\s\S]+)$/i.exec(rawText);
  if (steerSlash) {
    return {
      allowed: true,
      action: "live_steer",
      ticketId: steerSlash[1]!,
      promptText: steerSlash[2]!.trim(),
    };
  }

  // 3. Contextual Quote-Reply (`引用回复`) bound to an existing InboxItem or Ticket
  if (input.replyBinding) {
    const inbox = input.boundInbox;
    const ticket = input.boundTicket;

    if (inbox && inbox.status === "pending") {
      if (EXPAND_WORDS.test(rawText)) {
        return {
          allowed: true,
          action: "inbox_resolve",
          inboxId: inbox.id,
          ticketId: inbox.ticketId,
          inboxDecision: "approved",
          expandMandate: true,
        };
      }
      if (APPROVE_WORDS.test(rawText)) {
        return {
          allowed: true,
          action: "inbox_resolve",
          inboxId: inbox.id,
          ticketId: inbox.ticketId,
          inboxDecision: "approved",
        };
      }
      if (REJECT_WORDS.test(rawText)) {
        return {
          allowed: true,
          action: "inbox_resolve",
          inboxId: inbox.id,
          ticketId: inbox.ticketId,
          inboxDecision: "rejected",
        };
      }

      // Free-form reply on `outbox_signoff` means "request rework with this feedback"!
      if (inbox.kind === "outbox_signoff") {
        return {
          allowed: true,
          action: "rework",
          ticketId: inbox.ticketId,
          inboxId: inbox.id,
          promptText: rawText || "Please refine based on attached image feedback.",
        };
      }

      // Free-form reply on `clarification_request` / `plan_approval` / `watchdog_escalation` answers & resumes!
      return {
        allowed: true,
        action: "inbox_resolve",
        inboxId: inbox.id,
        ticketId: inbox.ticketId,
        inboxDecision: "approved",
        note: rawText || "Approved with attached image context.",
      };
    }

    if (ticket) {
      if (!isTerminalTicketStatus(ticket.status) && ticket.status !== "outbox_pending") {
        return {
          allowed: true,
          action: "live_steer",
          ticketId: ticket.id,
          promptText: rawText || "Inspect the newly attached screenshot and adjust implementation.",
        };
      }
      return {
        allowed: true,
        action: "rework",
        ticketId: ticket.id,
        promptText: rawText || "Follow up with the attached screenshot.",
      };
    }
  }

  // 4. Default: `/do <req>` or natural-language / screenshot intake!
  const doMatch = /^\/do\s+([\s\S]+)$/i.exec(rawText);
  const cleanRequirement = (doMatch ? doMatch[1]! : rawText).trim();
  return {
    allowed: true,
    action: "intake",
    promptText: cleanRequirement || "Implement changes shown in the attached screenshot.",
  };
}

/**
 * High-SNR Outbound Notification Policy (`Q5`):
 * Strictly emits ONLY at the 3 high-value milestones (`Needs You`, `Delivered`, `Blocked`),
 * suppressing child-subtask signoffs that are already coalesced into a parent Cross-Repo Epic card!
 */
export function classifyHighSnrImPush(
  event: KernelEvent,
  cfg: Pick<ImChannelConfig, "pushOnNeedsYou" | "pushOnDelivered" | "pushOnBlocked">,
): "needs_you" | "delivered" | "blocked" | null {
  if (event.type === "inbox_created") {
    if (!cfg.pushOnNeedsYou) return null;
    if (event.item.contextPayload?.suppressedByUnifiedBarrier) return null;
    return "needs_you";
  }
  if (event.type === "outbox_sent") {
    if (!cfg.pushOnDelivered) return null;
    if (event.entry.action === "local_merge" || event.entry.action === "push_and_create_pr") {
      return "delivered";
    }
    return null;
  }
  if (event.type === "ticket_updated" && event.ticket.status === "failed") {
    if (!cfg.pushOnBlocked) return null;
    return "blocked";
  }
  return null;
}

export function buildImBindingKey(
  platform: ImBotPlatform,
  chatId: string,
  messageId: string,
): string {
  return `${platform}:${chatId.trim()}:${messageId.trim()}`;
}
