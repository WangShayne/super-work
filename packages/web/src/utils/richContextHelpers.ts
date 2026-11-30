// v1.9.0 Pure UI helpers for @file autocomplete & GitHub/GitLab link detection.

export interface ActiveAtMentionToken {
  start: number;
  end: number;
  query: string;
}

/**
 * Detect an active `@<query>` token immediately preceding `cursorOffset`.
 * Ignores email addresses (`foo@bar`) and `@super-work`.
 */
export function detectActiveAtToken(
  text: string,
  cursorOffset: number,
): ActiveAtMentionToken | null {
  const pos = Math.max(0, Math.min(text.length, cursorOffset));
  const prefix = text.slice(0, pos);
  const match = /(?:^|[\s([{"'`])@([a-zA-Z0-9_./-]*)$/.exec(prefix);
  if (!match) return null;
  const query = match[1] ?? "";
  if (query.toLowerCase() === "super-work") return null;
  const start = pos - query.length - 1;
  return { start, end: pos, query };
}

/** Replace the active `@<query>` token with `@<selectedPath> ` and return the new cursor position. */
export function replaceActiveAtToken(
  text: string,
  token: ActiveAtMentionToken,
  selectedPath: string,
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const needsSpace = !after.startsWith(" ");
  const inserted = `@${selectedPath}${needsSpace ? " " : ""}`;
  return {
    nextText: `${before}${inserted}${after}`,
    nextCursor: before.length + inserted.length,
  };
}

/** Extract GitHub Issue/PR and GitLab Issue/MR URLs from pasted or typed text. */
export function extractTrackableExternalUrls(text: string): string[] {
  if (!text) return [];
  const urls: string[] = [];
  const re =
    /https?:\/\/[^\s<>()"']+(?:\/(?:issues|pull)\/\d+|\/-\/(?:issues|merge_requests)\/\d+|\/merge_requests\/\d+)/gi;
  for (const m of text.matchAll(re)) {
    const cleaned = m[0]!.replace(/[),.;:!?]+$/, "");
    if (!urls.includes(cleaned)) urls.push(cleaned);
  }
  return urls;
}
