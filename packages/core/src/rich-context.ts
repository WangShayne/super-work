// v1.9.0 Pure rich-context & @super-work mention helpers — browser-safe.
import type {
  ContextImageAttachment,
  InlineMemory,
  ResolvedExternalLink,
} from "./domain-types/ticket.ts";
import { extractMentionedPaths } from "./intake.ts";
import { normalizeScopePattern } from "./mandate.ts";

/** True when a review comment or note explicitly summons `@super-work` (case-insensitive). */
export function hasExplicitSuperWorkMention(text: string | undefined | null): boolean {
  if (!text) return false;
  return /(?:^|[\s(>["'`])@super-work\b/i.test(text);
}

/** Merge incoming attachments, resolved external links, and @file mentions into Ticket.inlineMemory. */
export function mergeInlineRichContext(
  existing: InlineMemory,
  incoming?: {
    attachments?: readonly ContextImageAttachment[];
    resolvedLinks?: readonly ResolvedExternalLink[];
    mentionedPaths?: readonly string[];
    textForMentions?: string;
  },
): InlineMemory {
  if (!incoming) return existing;

  const autoMentions = incoming.textForMentions ? extractMentionedPaths(incoming.textForMentions) : [];
  const nextMentions = Array.from(
    new Set([
      ...(existing.mentionedPaths ?? []),
      ...(incoming.mentionedPaths ?? []).map((p) => normalizeScopePattern(p.trim())).filter(Boolean),
      ...autoMentions,
    ]),
  );

  const attMap = new Map<string, ContextImageAttachment>();
  for (const a of existing.attachments ?? []) {
    if (a?.id) attMap.set(a.id, a);
  }
  for (const a of incoming.attachments ?? []) {
    if (a?.id) attMap.set(a.id, a);
  }
  const nextAttachments = Array.from(attMap.values());

  const linkMap = new Map<string, ResolvedExternalLink>();
  for (const l of existing.resolvedLinks ?? []) {
    if (l?.url) linkMap.set(l.url, l);
  }
  for (const l of incoming.resolvedLinks ?? []) {
    if (l?.url) linkMap.set(l.url, l);
  }
  const nextLinks = Array.from(linkMap.values());

  return {
    ...existing,
    ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {}),
    ...(nextLinks.length > 0 ? { resolvedLinks: nextLinks } : {}),
    ...(nextMentions.length > 0 ? { mentionedPaths: nextMentions } : {}),
  };
}

/** Ensure explicitly @-mentioned repository paths are included in Mandate.allowedPaths. */
export function mergeAllowedPathsWithMentions(
  allowedPaths: readonly string[],
  mentionedPaths?: readonly string[],
  textForMentions?: string,
): string[] {
  const base = allowedPaths.length > 0 ? [...allowedPaths] : ["**"];
  if (base.includes("**") || base.includes("*")) return base;
  const autoMentions = textForMentions ? extractMentionedPaths(textForMentions) : [];
  const extras = [
    ...(mentionedPaths ?? []).map((p) => normalizeScopePattern(p.trim())).filter(Boolean),
    ...autoMentions,
  ];
  if (extras.length === 0) return base;
  return Array.from(new Set([...base, ...extras]));
}
