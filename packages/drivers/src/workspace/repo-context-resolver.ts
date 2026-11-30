// v1.9.0 Fast Repository @file Fuzzy Search & External GitHub/GitLab Issue/PR/MR Link Resolver.
import { existsSync } from "node:fs";
import type { GitLabHostConnection, ResolvedExternalLink } from "@super-work/core";
import { nowIso } from "@super-work/core";
import { redactSecrets } from "../llm/control-plane-symmetric.ts";
import { matchGitlabConnectionForUrl, normalizeGitlabHostUrl } from "../sources/gitlab-source.ts";
import { runGit } from "./git-command-runner.ts";

export interface RepoFileMatch {
  path: string;
  kind: "file" | "dir";
  score: number;
}

const SENSITIVE_FILE_RE = /(?:^|\/)(?:\.env(?:\..+)?|.*\.pem|.*\.key|id_rsa|id_ed25519)$/i;

function isForbiddenPath(relPath: string, forbiddenPaths?: readonly string[]): boolean {
  if (SENSITIVE_FILE_RE.test(relPath)) return true;
  for (const raw of forbiddenPaths ?? []) {
    const clean = raw.trim().replace(/^\.?\//, "").replace(/\/+\*\*$/, "").replace(/\/+$/, "");
    if (!clean) continue;
    if (relPath === clean || relPath.startsWith(`${clean}/`)) return true;
  }
  return false;
}

function scoreCandidate(path: string, queryLower: string): number {
  if (!queryLower) {
    // Prefer top-level directories and shallow source files when query is empty
    const depth = path.split("/").length;
    return 100 - depth * 8;
  }
  const lower = path.toLowerCase();
  const parts = lower.replace(/\/+$/, "").split("/");
  const base = parts[parts.length - 1] ?? lower;

  if (base === queryLower) return 1000;
  if (base.startsWith(queryLower)) return 850 - parts.length * 5;
  if (lower.startsWith(queryLower)) return 760 - parts.length * 4;
  const baseIdx = base.indexOf(queryLower);
  if (baseIdx >= 0) return 650 - baseIdx * 6 - parts.length * 3;
  const pathIdx = lower.indexOf(queryLower);
  if (pathIdx >= 0) return 450 - Math.min(120, pathIdx * 2);

  // Subsequence fuzzy match on basename (e.g. "hc" -> "HeroComposer.tsx")
  let qi = 0;
  for (let i = 0; i < base.length && qi < queryLower.length; i++) {
    if (base[i] === queryLower[qi]) qi++;
  }
  if (qi === queryLower.length) return 260 - base.length;
  return -1;
}

/** Fast tracked file & directory autocomplete for `@` mentions in HeroComposer / Live Steer. */
export async function searchRepoFiles(input: {
  rootRepoPath: string;
  query?: string;
  forbiddenPaths?: readonly string[];
  limit?: number;
}): Promise<RepoFileMatch[]> {
  const { rootRepoPath, forbiddenPaths } = input;
  const limit = Math.max(1, Math.min(60, input.limit ?? 24));
  const queryLower = (input.query ?? "").trim().replace(/^@+/, "").toLowerCase();

  if (!rootRepoPath || !existsSync(rootRepoPath)) return [];
  const lsRes = await runGit(["ls-files"], rootRepoPath);
  if (lsRes.exitCode !== 0) return [];

  const files = lsRes.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter((p) => Boolean(p) && !isForbiddenPath(p, forbiddenPaths));

  const dirs = new Set<string>();
  for (const f of files) {
    const segs = f.split("/");
    for (let i = 1; i < segs.length && i <= 4; i++) {
      const dir = `${segs.slice(0, i).join("/")}/`;
      if (!isForbiddenPath(dir.slice(0, -1), forbiddenPaths)) {
        dirs.add(dir);
      }
    }
  }

  const scored: RepoFileMatch[] = [];
  for (const d of dirs) {
    const s = scoreCandidate(d, queryLower);
    if (s >= 0) scored.push({ path: d, kind: "dir", score: s + 4 });
  }
  for (const f of files) {
    const s = scoreCandidate(f, queryLower);
    if (s >= 0) scored.push({ path: f, kind: "file", score: s });
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.path.localeCompare(b.path)));
  return scored.slice(0, limit);
}

/** Parse a GitHub or GitLab Issue / PR / MR URL into structured coordinates. */
export function parseExternalContextUrl(rawUrl: string):
  | {
      provider: "github";
      kind: "issue" | "pr";
      hostUrl: string;
      repoPath: string;
      number: number;
      cleanUrl: string;
    }
  | {
      provider: "gitlab";
      kind: "issue" | "mr";
      hostUrl: string;
      repoPath: string;
      number: number;
      cleanUrl: string;
    }
  | null {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const hostUrl = `${u.protocol}//${u.host}`;
  const path = u.pathname.replace(/\/+$/, "");

  // GitHub: /<owner>/<repo>/(issues|pull)/<number>
  if (u.hostname.toLowerCase() === "github.com") {
    const ghMatch = /^\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)(?:\/.*)?$/i.exec(path);
    if (!ghMatch) return null;
    const repoPath = ghMatch[1]!;
    const kind = ghMatch[2]!.toLowerCase() === "pull" ? "pr" : "issue";
    const number = Number(ghMatch[3]);
    return {
      provider: "github",
      kind,
      hostUrl,
      repoPath,
      number,
      cleanUrl: `${hostUrl}/${repoPath}/${ghMatch[2]!.toLowerCase()}/${number}`,
    };
  }

  // GitLab (cloud or self-hosted, supports multi-level subgroups):
  // /<group(/subgroup)*>/<project>/-/(issues|merge_requests)/<iid>
  // or legacy without `/-/`
  const glDash = /^\/(.+?)\/-\/(issues|merge_requests)\/(\d+)(?:\/.*)?$/i.exec(path);
  const glLegacy = !glDash ? /^\/(.+?)\/(issues|merge_requests)\/(\d+)(?:\/.*)?$/i.exec(path) : null;
  const m = glDash ?? glLegacy;
  if (!m) return null;
  const repoPath = m[1]!.replace(/^\/+|\/+$/g, "");
  if (!repoPath.includes("/")) return null;
  const kind = m[2]!.toLowerCase() === "merge_requests" ? "mr" : "issue";
  const number = Number(m[3]);
  return {
    provider: "gitlab",
    kind,
    hostUrl,
    repoPath,
    number,
    cleanUrl: `${hostUrl}/${repoPath}/-/${m[2]!.toLowerCase()}/${number}`,
  };
}

async function runGhJson(args: string[], ghBin = "gh"): Promise<Record<string, any> | null> {
  if (!Bun.which(ghBin)) return null;
  try {
    const proc = Bun.spawn([ghBin, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    if (exitCode !== 0 || !stdout.trim()) return null;
    return JSON.parse(stdout) as Record<string, any>;
  } catch {
    return null;
  }
}

/** Resolve a GitHub Issue/PR or self-hosted/cloud GitLab Issue/MR URL into rich context. */
export async function resolveExternalContextLink(
  rawUrl: string,
  options?: {
    ghBin?: string;
    gitlabConnections?: readonly GitLabHostConnection[];
  },
): Promise<ResolvedExternalLink> {
  const parsed = parseExternalContextUrl(rawUrl);
  if (!parsed) {
    throw new Error("Unsupported URL: expected a GitHub Issue/PR or GitLab Issue/MR link.");
  }

  if (parsed.provider === "github") {
    const ghBin = options?.ghBin ?? "gh";
    if (parsed.kind === "issue") {
      const ghData = await runGhJson(
        [
          "issue",
          "view",
          String(parsed.number),
          "--repo",
          parsed.repoPath,
          "--json",
          "number,title,state,body,author,comments",
        ],
        ghBin,
      );
      if (ghData) {
        const comments = Array.isArray(ghData.comments)
          ? ghData.comments
              .slice(-5)
              .map((c: any) => `@${c.author?.login ?? "user"}: ${String(c.body ?? "").trim().slice(0, 240)}`)
              .join("\n")
          : "";
        return {
          url: parsed.cleanUrl,
          provider: "github",
          kind: "issue",
          repoPath: parsed.repoPath,
          number: parsed.number,
          title: String(ghData.title ?? `#${parsed.number}`),
          state: String(ghData.state ?? "OPEN").toLowerCase(),
          author: ghData.author?.login,
          bodyExcerpt: String(ghData.body ?? "").trim().slice(0, 1600),
          ...(comments ? { commentsSummary: comments } : {}),
          resolvedAt: nowIso(),
        };
      }
    } else {
      const ghData = await runGhJson(
        [
          "pr",
          "view",
          String(parsed.number),
          "--repo",
          parsed.repoPath,
          "--json",
          "number,title,state,body,author,headRefName,comments,reviews",
        ],
        ghBin,
      );
      if (ghData) {
        const notes = [
          ...(Array.isArray(ghData.reviews)
            ? ghData.reviews
                .filter((r: any) => r.body?.trim())
                .slice(-3)
                .map((r: any) => `[Review ${r.state ?? ""}] @${r.author?.login ?? "reviewer"}: ${String(r.body).trim().slice(0, 240)}`)
            : []),
          ...(Array.isArray(ghData.comments)
            ? ghData.comments
                .slice(-4)
                .map((c: any) => `@${c.author?.login ?? "user"}: ${String(c.body ?? "").trim().slice(0, 240)}`)
            : []),
        ].join("\n");
        return {
          url: parsed.cleanUrl,
          provider: "github",
          kind: "pr",
          repoPath: parsed.repoPath,
          number: parsed.number,
          title: String(ghData.title ?? `PR #${parsed.number}`),
          state: String(ghData.state ?? "OPEN").toLowerCase(),
          author: ghData.author?.login,
          branchName: typeof ghData.headRefName === "string" ? ghData.headRefName : undefined,
          bodyExcerpt: String(ghData.body ?? "").trim().slice(0, 1600),
          ...(notes ? { commentsSummary: notes } : {}),
          resolvedAt: nowIso(),
        };
      }
    }

    // Unauthenticated public GitHub API fallback
    const apiSub = parsed.kind === "pr" ? "pulls" : "issues";
    const res = await fetch(`https://api.github.com/repos/${parsed.repoPath}/${apiSub}/${parsed.number}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "super-work" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Failed to resolve GitHub ${parsed.kind.toUpperCase()} #${parsed.number} (HTTP ${res.status})`);
    }
    const pub = (await res.json()) as Record<string, any>;
    return {
      url: parsed.cleanUrl,
      provider: "github",
      kind: parsed.kind,
      repoPath: parsed.repoPath,
      number: parsed.number,
      title: String(pub.title ?? `#${parsed.number}`),
      state: String(pub.state ?? "open").toLowerCase(),
      author: pub.user?.login,
      branchName: typeof pub.head?.ref === "string" ? pub.head.ref : undefined,
      bodyExcerpt: String(pub.body ?? "").trim().slice(0, 1600),
      resolvedAt: nowIso(),
    };
  }

  // GitLab (self-hosted or cloud)
  const conn = matchGitlabConnectionForUrl(parsed.hostUrl, options?.gitlabConnections ?? []);
  const base = normalizeGitlabHostUrl(conn?.hostUrl ?? parsed.hostUrl);
  const token = conn?.accessToken?.trim() ?? "";
  const encodedProj = encodeURIComponent(parsed.repoPath);
  const sub = parsed.kind === "mr" ? "merge_requests" : "issues";
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(token ? { "PRIVATE-TOKEN": token } : {}),
  };
  const fetchOpts: RequestInit & { tls?: { rejectUnauthorized?: boolean } } = {
    headers,
    signal: AbortSignal.timeout(12_000),
    ...(conn?.insecureTls ? { tls: { rejectUnauthorized: false } } : {}),
  };

  const mainRes = await fetch(`${base}/api/v4/projects/${encodedProj}/${sub}/${parsed.number}`, fetchOpts as RequestInit);
  if (!mainRes.ok) {
    const errText = await mainRes.text().catch(() => "");
    throw new Error(
      redactSecrets(
        `GitLab ${parsed.kind.toUpperCase()} #${parsed.number} fetch failed (HTTP ${mainRes.status}): ${errText.slice(0, 160)}`,
        token ? [token] : [],
      ),
    );
  }
  const item = (await mainRes.json()) as Record<string, any>;

  let commentsSummary = "";
  const notesRes = await fetch(
    `${base}/api/v4/projects/${encodedProj}/${sub}/${parsed.number}/notes?per_page=8`,
    fetchOpts as RequestInit,
  ).catch(() => null);
  if (notesRes?.ok) {
    const notes = (await notesRes.json().catch(() => [])) as Array<Record<string, any>>;
    commentsSummary = notes
      .filter((n) => !n.system && typeof n.body === "string" && n.body.trim())
      .slice(-5)
      .map((n) => `@${n.author?.username ?? "user"}: ${String(n.body).trim().slice(0, 240)}`)
      .join("\n");
  }

  return {
    url: parsed.cleanUrl,
    provider: "gitlab",
    kind: parsed.kind,
    repoPath: parsed.repoPath,
    number: parsed.number,
    title: String(item.title ?? `#${parsed.number}`),
    state: String(item.state ?? "opened").toLowerCase(),
    author: item.author?.username,
    branchName: typeof item.source_branch === "string" ? item.source_branch : undefined,
    bodyExcerpt: String(item.description ?? "").trim().slice(0, 1600),
    ...(commentsSummary ? { commentsSummary } : {}),
    resolvedAt: nowIso(),
  };
}
