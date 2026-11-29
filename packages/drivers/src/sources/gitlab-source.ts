import { existsSync } from "node:fs";
import type {
  GitLabHostConnection,
  OutboxEntry,
  RepoConfig,
  SuperWorkKernel,
  Ticket,
} from "@super-work/core";
import { redactSecrets } from "../llm/control-plane-symmetric.ts";
import { runGit } from "../workspace/git-command-runner.ts";
import { appendClosesIssue } from "./gh-cli-source.ts";

export function normalizeGitlabHostUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const u = new URL(trimmed);
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("GitLab hostUrl must use http:// or https://");
  }
  return `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")}`;
}

export function matchGitlabConnectionForUrl(
  targetUrlOrHost: string | undefined,
  connections: readonly GitLabHostConnection[],
): GitLabHostConnection | undefined {
  if (!targetUrlOrHost) return undefined;
  const enabled = connections.filter((c) => c.enabled !== false && c.hostUrl?.trim());
  if (enabled.length === 0) return undefined;

  let wantedHost = "";
  try {
    if (/^(https?|ssh):\/\//i.test(targetUrlOrHost)) {
      wantedHost = new URL(targetUrlOrHost).host.toLowerCase();
    } else {
      const scp = /^[\w.-]+@([\w.-]+):/.exec(targetUrlOrHost);
      wantedHost = (scp?.[1] ?? targetUrlOrHost).toLowerCase();
    }
  } catch {
    wantedHost = targetUrlOrHost.toLowerCase();
  }
  const wantedHostOnly = wantedHost.split(":")[0] ?? wantedHost;

  for (const conn of enabled) {
    try {
      const cu = new URL(conn.hostUrl.trim());
      if (cu.host.toLowerCase() === wantedHost || cu.hostname.toLowerCase() === wantedHostOnly) {
        return conn;
      }
    } catch {
      // Ignore invalid saved URL
    }
  }
  return undefined;
}

async function gitlabFetchJson<T>(
  conn: GitLabHostConnection,
  apiPath: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const base = normalizeGitlabHostUrl(conn.hostUrl);
  const token = conn.accessToken?.trim() ?? "";
  const url = `${base}/api/v4${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init?.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { "PRIVATE-TOKEN": token } : {}),
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };

  const fetchOpts: RequestInit & { tls?: { rejectUnauthorized?: boolean } } = {
    ...init,
    headers,
    signal: AbortSignal.timeout(init?.timeoutMs ?? 15_000),
    ...(conn.insecureTls ? { tls: { rejectUnauthorized: false } } : {}),
  };

  let res: Response;
  try {
    res = await fetch(url, fetchOpts as RequestInit);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(redactSecrets(`GitLab request failed: ${msg}`, [token]));
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(
      redactSecrets(`GitLab API HTTP ${res.status}: ${bodyText.slice(0, 260)}`, [token]),
    );
  }
  return (await res.json()) as T;
}

export async function testGitlabHostConnection(conn: GitLabHostConnection): Promise<{
  ok: boolean;
  latencyMs: number;
  username?: string;
  message: string;
}> {
  const started = Date.now();
  try {
    const user = await gitlabFetchJson<{ username?: string; name?: string }>(conn, "/user", {
      timeoutMs: 10_000,
    });
    const latencyMs = Date.now() - started;
    const who = user.username ? `@${user.username}` : user.name || "authenticated";
    return {
      ok: true,
      latencyMs,
      username: user.username,
      message: `Connected as ${who} (${latencyMs}ms)`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

async function runGitWithGitlabAuth(
  args: string[],
  cwd: string,
  conn?: GitLabHostConnection,
  remoteUrl?: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const prefix: string[] = [];
  const token = conn?.accessToken?.trim();
  const isHttpRemote = Boolean(remoteUrl && /^https?:\/\//i.test(remoteUrl));
  if (conn?.insecureTls && isHttpRemote) {
    prefix.push("-c", "http.sslVerify=false");
  }
  if (token && isHttpRemote) {
    const b64 = Buffer.from(`oauth2:${token}`).toString("base64");
    prefix.push("-c", "credential.helper=", "-c", `http.extraHeader=Authorization: Basic ${b64}`);
  }
  const res = await runGit([...prefix, ...args], cwd);
  const secrets = token ? [token, Buffer.from(`oauth2:${token}`).toString("base64")] : [];
  return {
    exitCode: res.exitCode,
    stdout: redactSecrets(res.stdout, secrets),
    stderr: redactSecrets(res.stderr, secrets),
  };
}

export async function executeGitlabOutboxAction(
  entry: OutboxEntry,
  repo: RepoConfig,
  ticket: Ticket,
  conn: GitLabHostConnection,
): Promise<Record<string, unknown>> {
  const projectPath = repo.gitlabProjectPath?.trim();
  if (!projectPath) {
    throw new Error(`Repo ${repo.name} has no gitlabProjectPath configured`);
  }
  const encodedProj = encodeURIComponent(projectPath);
  const branchName = String(entry.payload.branchName ?? ticket.branchName ?? "").trim();
  const worktreePath =
    typeof entry.payload.worktreePath === "string"
      ? entry.payload.worktreePath
      : ticket.worktreePath;

  if (entry.action === "push_and_create_pr") {
    if (!branchName) {
      throw new Error(`Ticket ${ticket.id} has no branchName for GitLab MR delivery`);
    }
    const gitCwd = worktreePath && existsSync(worktreePath) ? worktreePath : repo.rootPath;
    const remoteRes = await runGit(["remote", "get-url", "origin"], repo.rootPath);
    const remoteUrl = remoteRes.exitCode === 0 ? remoteRes.stdout.trim() : "";
    if (!remoteUrl) {
      throw new Error(`Repository ${repo.name} has no git remote 'origin'`);
    }

    const pushRes = await runGitWithGitlabAuth(
      ["push", "-u", "origin", branchName],
      gitCwd,
      conn,
      remoteUrl,
    );
    if (pushRes.exitCode !== 0) {
      throw new Error(`git push failed: ${pushRes.stderr.trim() || pushRes.stdout.trim()}`);
    }

    const openMrs = await gitlabFetchJson<Array<{ iid: number; web_url: string }>>(
      conn,
      `/projects/${encodedProj}/merge_requests?state=opened&source_branch=${encodeURIComponent(branchName)}`,
    ).catch(() => []);

    const existingMr = openMrs[0];
    if (existingMr?.iid) {
      const updateBody = `[super-work] Updated branch \`${branchName}\`:\n\n${String(entry.payload.summary ?? ticket.description)}`;
      await gitlabFetchJson(
        conn,
        `/projects/${encodedProj}/merge_requests/${existingMr.iid}/notes`,
        {
          method: "POST",
          body: JSON.stringify({ body: updateBody }),
        },
      );
      return {
        mode: "gitlab_mr_updated",
        branchName,
        prNumber: existingMr.iid,
        prUrl: existingMr.web_url,
      };
    }

    const createdMr = await gitlabFetchJson<{ iid: number; web_url: string }>(
      conn,
      `/projects/${encodedProj}/merge_requests`,
      {
        method: "POST",
        body: JSON.stringify({
          source_branch: branchName,
          target_branch: repo.baseBranch,
          title: ticket.title,
          description: appendClosesIssue(
            String(entry.payload.summary ?? ticket.description),
            entry.payload.githubIssueNumber,
          ),
        }),
      },
    );
    return {
      mode: "gitlab_mr",
      branchName,
      prNumber: createdMr.iid,
      prUrl: createdMr.web_url,
    };
  }

  if (entry.action === "comment_issue" || entry.action === "comment_pr") {
    const iid = Number(entry.payload.number ?? 0);
    if (!iid) return { mode: "local_recorded", body: entry.payload.body };
    const sub = entry.action === "comment_issue" ? "issues" : "merge_requests";
    await gitlabFetchJson(conn, `/projects/${encodedProj}/${sub}/${iid}/notes`, {
      method: "POST",
      body: JSON.stringify({ body: String(entry.payload.body ?? "") }),
    });
    return { mode: "gitlab_comment", number: iid };
  }

  if (entry.action === "close_issue") {
    const iid = Number(entry.payload.number ?? 0);
    if (!iid) return { mode: "local_recorded", body: entry.payload.body };
    const commentBody = String(entry.payload.body ?? "").trim();
    if (commentBody) {
      await gitlabFetchJson(conn, `/projects/${encodedProj}/issues/${iid}/notes`, {
        method: "POST",
        body: JSON.stringify({ body: commentBody }),
      }).catch(() => {});
    }
    await gitlabFetchJson(conn, `/projects/${encodedProj}/issues/${iid}`, {
      method: "PUT",
      body: JSON.stringify({ state_event: "close" }),
    });
    return { mode: "gitlab_issue_closed", number: iid };
  }

  return { mode: "noop" };
}

export class GitLabPollingSource {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;

  constructor(
    private readonly kernel: SuperWorkKernel,
    private readonly getConnections: () => Promise<GitLabHostConnection[]>,
    private readonly intervalMs = 30_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollOnce(): Promise<number> {
    if (this.isPolling) return 0;
    this.isPolling = true;
    let ingestedCount = 0;

    try {
      const [repos, connections] = await Promise.all([
        this.kernel.stateStore.listRepos(),
        this.getConnections(),
      ]);
      const configured = repos.filter((r) => Boolean(r.gitlabProjectPath) && r.mode !== "off");
      if (configured.length === 0 || connections.length === 0) return 0;

      for (const repo of configured) {
        const conn =
          matchGitlabConnectionForUrl(repo.gitlabHostUrl ?? "https://gitlab.com", connections) ??
          connections.find((c) => c.enabled !== false && c.accessToken?.trim());
        if (!conn?.accessToken?.trim()) continue;
        ingestedCount += await this.pollRepo(repo, conn).catch(() => 0);
      }
    } catch {
      // Never crash daemon loop on transient GitLab polling failure
    } finally {
      this.isPolling = false;
    }
    return ingestedCount;
  }

  private async pollRepo(repo: RepoConfig, conn: GitLabHostConnection): Promise<number> {
    const projectPath = repo.gitlabProjectPath!;
    const encodedProj = encodeURIComponent(projectPath);
    let count = 0;

    const issues = await gitlabFetchJson<
      Array<{
        iid: number;
        title: string;
        description?: string | null;
        updated_at?: string;
        author?: { username?: string };
        web_url?: string;
      }>
    >(conn, `/projects/${encodedProj}/issues?state=opened&per_page=20`);

    for (const issue of issues) {
      const body = issue.description ?? issue.title;
      if (body.includes("[super-work]")) continue;

      const res = await this.kernel.ingestTrigger({
        repoId: repo.id,
        source: "gitlab_issue",
        externalRef: `gl:${projectPath}:issue:${issue.iid}:root`,
        threadKey: `gl:${projectPath}:issue:${issue.iid}`,
        title: `#${issue.iid} ${issue.title}`,
        rawText: body || issue.title,
        payload: {
          issueNumber: issue.iid,
          author: issue.author?.username,
          gitlabProjectPath: projectPath,
          url: issue.web_url,
        },
      });
      if (res.action !== "duplicate") count += 1;

      const notes = await gitlabFetchJson<
        Array<{
          id: number;
          body: string;
          system?: boolean;
          author?: { username?: string };
        }>
      >(conn, `/projects/${encodedProj}/issues/${issue.iid}/notes?per_page=30`).catch(() => []);

      for (const note of notes) {
        if (note.system || !note.body || note.body.includes("[super-work]")) continue;
        const nRes = await this.kernel.ingestTrigger({
          repoId: repo.id,
          source: "gitlab_issue",
          externalRef: `gl:${projectPath}:issue:${issue.iid}:note:${note.id}`,
          threadKey: `gl:${projectPath}:issue:${issue.iid}`,
          title: `Note on #${issue.iid}`,
          rawText: note.body,
          payload: {
            issueNumber: issue.iid,
            author: note.author?.username,
            gitlabProjectPath: projectPath,
          },
        });
        if (nRes.action !== "duplicate") count += 1;
      }
    }

    return count;
  }
}
