import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export type RemoteGitAuth =
  | { mode: "system" }
  | { mode: "token"; username?: string; token: string }
  | { mode: "ssh_key"; sshKeyPath: string };

export class RepoImportError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = "RepoImportError";
  }
}

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function exec(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<ExecResult> {
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr, timedOut });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      stderr = err instanceof Error ? err.message : String(err);
      resolvePromise({ code: 127, stdout, stderr, timedOut });
      return;
    }
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill("SIGKILL");
      },
      opts.timeoutMs ?? 120_000,
    );
    child.stdout?.on("data", (d) => (stdout += String(d)));
    child.stderr?.on("data", (d) => (stderr += String(d)));
    child.on("error", (err) => {
      stderr += err.message;
      done(127);
    });
    child.on("close", (code) => done(code ?? 1));
  });
}

// ---------- OS native folder picker ----------

export interface PickDirectoryResult {
  cancelled: boolean;
  unsupported?: boolean;
  path?: string;
  message?: string;
}

function trimTrailingSlash(p: string): string {
  const t = p.trim();
  return t.length > 1 ? t.replace(/[\\/]+$/, "") || "/" : t;
}

export async function pickDirectoryWithOsDialog(prompt = "Select folder"): Promise<PickDirectoryResult> {
  const safePrompt = prompt.replace(/[\\"\r\n]/g, " ");
  const unsupported = (message: string): PickDirectoryResult => ({
    cancelled: false,
    unsupported: true,
    message,
  });
  try {
    if (process.platform === "darwin") {
      const r = await exec(
        "osascript",
        ["-e", `POSIX path of (choose folder with prompt "${safePrompt}")`],
        { timeoutMs: 300_000 },
      );
      if (r.code === 0 && r.stdout.trim()) {
        return { cancelled: false, path: trimTrailingSlash(r.stdout) };
      }
      if (/-128|User canceled/i.test(r.stderr)) return { cancelled: true };
      return unsupported(r.stderr.trim() || "osascript unavailable");
    }
    if (process.platform === "win32") {
      const script =
        "Add-Type -AssemblyName System.Windows.Forms;" +
        `$d=New-Object System.Windows.Forms.FolderBrowserDialog;$d.Description='${safePrompt.replace(/'/g, "''")}';` +
        "if($d.ShowDialog() -eq 'OK'){Write-Output $d.SelectedPath}";
      const r = await exec("powershell", ["-NoProfile", "-STA", "-Command", script], {
        timeoutMs: 300_000,
      });
      if (r.code === 0) {
        return r.stdout.trim()
          ? { cancelled: false, path: trimTrailingSlash(r.stdout) }
          : { cancelled: true };
      }
      return unsupported(r.stderr.trim() || "powershell unavailable");
    }
    const candidates: Array<[string, string[]]> = [
      ["zenity", ["--file-selection", "--directory", `--title=${safePrompt}`]],
      ["kdialog", ["--getexistingdirectory", homedir(), "--title", safePrompt]],
    ];
    for (const [cmd, args] of candidates) {
      const r = await exec(cmd, args, { timeoutMs: 300_000 });
      if (r.code === 127) continue;
      if (r.code === 0 && r.stdout.trim()) {
        return { cancelled: false, path: trimTrailingSlash(r.stdout) };
      }
      if (r.code === 1) return { cancelled: true };
    }
    return unsupported("No GUI folder dialog (zenity/kdialog) available");
  } catch (err) {
    return unsupported(err instanceof Error ? err.message : String(err));
  }
}

// ---------- Embedded directory browser ----------

export interface BrowseDirEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
}

export interface BrowseDirResult {
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  entries: BrowseDirEntry[];
}

export function browseLocalDirectories(dirPath?: string): BrowseDirResult {
  const target = dirPath?.trim() ? resolve(dirPath.trim()) : homedir();
  let current: string;
  try {
    current = realpathSync(target);
    if (!statSync(current).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new RepoImportError(`Directory does not exist or is not accessible: ${target}`);
  }
  let names: string[];
  try {
    names = readdirSync(current);
  } catch {
    throw new RepoImportError(`Cannot read directory: ${current}`);
  }
  const entries: BrowseDirEntry[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const full = join(current, name);
    try {
      if (!statSync(full).isDirectory()) continue;
    } catch {
      continue;
    }
    entries.push({ name, path: full, isGitRepo: existsSync(join(full, ".git")) });
  }
  entries.sort((a, b) =>
    a.isGitRepo === b.isGitRepo ? a.name.localeCompare(b.name) : a.isGitRepo ? -1 : 1,
  );
  const parent = dirname(current);
  return {
    currentPath: current,
    parentPath: parent === current ? null : parent,
    homePath: homedir(),
    entries,
  };
}

// ---------- Git metadata / URL helpers ----------

export function extractGithubRepo(url: string): string | undefined {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/**
 * Parse a GitLab remote URL (supporting self-hosted hosts, custom ports, and multi-level subgroups
 * like `group/subgroup/repo`). Matches `gitlab.com`, hosts containing `gitlab`, or any host in `knownHostUrls`.
 */
export function extractGitlabRemote(
  url: string,
  knownHostUrls: readonly string[] = [],
): { hostUrl: string; projectPath: string } | undefined {
  const trimmed = url.trim();
  if (!trimmed || extractGithubRepo(trimmed)) return undefined;

  const knownHosts = new Map<string, string>();
  for (const raw of knownHostUrls) {
    try {
      const u = new URL(raw.trim().replace(/\/+$/, ""));
      knownHosts.set(u.host.toLowerCase(), `${u.protocol}//${u.host}`);
      knownHosts.set(u.hostname.toLowerCase(), `${u.protocol}//${u.host}`);
    } catch {
      // Ignore malformed hostUrl
    }
  }

  // HTTP(S) or SSH URL: https://gitlab.co/group/sub/repo.git | ssh://git@gitlab.co:2222/group/sub/repo.git
  const httpOrSsh = /^(https?|ssh):\/\/(?:[^@/\s]+@)?([^/\s]+)\/(.+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (httpOrSsh) {
    const proto = httpOrSsh[1]!.toLowerCase();
    const hostPort = httpOrSsh[2]!;
    const hostOnly = hostPort.split(":")[0]!.toLowerCase();
    const pathPart = httpOrSsh[3]!.replace(/^\/+|\/+$/g, "");
    if (!pathPart.includes("/")) return undefined;
    const matchedBase =
      knownHosts.get(hostPort.toLowerCase()) ??
      knownHosts.get(hostOnly) ??
      (hostOnly.includes("gitlab")
        ? `${proto === "http" ? "http" : "https"}://${proto === "ssh" ? hostOnly : hostPort}`
        : undefined);
    if (!matchedBase) return undefined;
    return { hostUrl: matchedBase, projectPath: pathPart };
  }

  // SCP-style SSH: git@gitlab.internal.co:group/sub/repo.git
  const scp = /^[\w.-]+@([\w.-]+):(.+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (scp) {
    const hostOnly = scp[1]!.toLowerCase();
    const pathPart = scp[2]!.replace(/^\/+|\/+$/g, "");
    if (!pathPart.includes("/")) return undefined;
    const matchedBase =
      knownHosts.get(hostOnly) ?? (hostOnly.includes("gitlab") ? `https://${hostOnly}` : undefined);
    if (!matchedBase) return undefined;
    return { hostUrl: matchedBase, projectPath: pathPart };
  }

  return undefined;
}

export interface GitLocalMetadata {
  isGitRepo: boolean;
  currentBranch?: string;
  remoteUrl?: string;
  githubRepo?: string;
  gitlabProjectPath?: string;
  gitlabHostUrl?: string;
}

export async function detectGitLocalMetadata(
  rootPath: string,
  knownGitlabHostUrls: readonly string[] = [],
): Promise<GitLocalMetadata> {
  if (!existsSync(join(rootPath, ".git"))) return { isGitRepo: false };
  const [branch, remote] = await Promise.all([
    exec("git", ["-C", rootPath, "rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 10_000 }),
    exec("git", ["-C", rootPath, "config", "--get", "remote.origin.url"], { timeoutMs: 10_000 }),
  ]);
  const remoteUrl = remote.code === 0 ? sanitizeRemoteUrl(remote.stdout.trim()) : undefined;
  const currentBranch =
    branch.code === 0 && branch.stdout.trim() && branch.stdout.trim() !== "HEAD"
      ? branch.stdout.trim()
      : undefined;
  const gitlab = remoteUrl ? extractGitlabRemote(remoteUrl, knownGitlabHostUrls) : undefined;
  return {
    isGitRepo: true,
    currentBranch,
    remoteUrl: remoteUrl || undefined,
    githubRepo: remoteUrl ? extractGithubRepo(remoteUrl) : undefined,
    ...(gitlab ? { gitlabProjectPath: gitlab.projectPath, gitlabHostUrl: gitlab.hostUrl } : {}),
  };
}

/** Strip embedded credentials (https://user:pass@host → https://host). */
export function sanitizeRemoteUrl(url: string): string {
  return url.replace(/^(https?:\/\/)[^@/\s]+@/i, "$1");
}

export function normalizeRemoteUrl(input: string): string {
  const raw = (input ?? "").trim();
  if (!raw) throw new RepoImportError("remoteUrl is required");
  if (raw.startsWith("-")) throw new RepoImportError("Invalid remote URL");
  if (/^[\w.-]+\/[\w.-]+$/.test(raw) && !existsSync(raw)) {
    return `https://github.com/${raw.replace(/\.git$/, "")}.git`;
  }
  if (/^(https?|ssh|git|file):\/\//i.test(raw) || /^[\w.-]+@[\w.-]+:/.test(raw)) return raw;
  throw new RepoImportError("Unsupported remote URL (use https://, ssh://, git@host:path or owner/repo)");
}

export function repoNameFromUrl(url: string): string {
  const cleaned = url.replace(/[\\/]+$/, "").replace(/\.git$/, "");
  const tail = cleaned.split(/[/:]/).pop() ?? "";
  return tail || basename(cleaned) || "repo";
}

// ---------- Auth + redaction ----------

interface GitInvocation {
  prefixArgs: string[];
  env: NodeJS.ProcessEnv;
  secrets: string[];
}

function buildGitInvocation(
  auth?: RemoteGitAuth,
  opts?: { insecureTls?: boolean; defaultTokenUsername?: string },
): GitInvocation {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
  };
  const prefixArgs: string[] = [];
  const secrets: string[] = [];
  if (opts?.insecureTls) {
    prefixArgs.push("-c", "http.sslVerify=false");
  }
  if (auth?.mode === "token") {
    if (!auth.token) throw new RepoImportError("token is required for token auth");
    const user = auth.username?.trim() || opts?.defaultTokenUsername || "x-access-token";
    const b64 = Buffer.from(`${user}:${auth.token}`).toString("base64");
    prefixArgs.push("-c", "credential.helper=", "-c", `http.extraHeader=Authorization: Basic ${b64}`);
    secrets.push(auth.token, b64);
  } else if (auth?.mode === "ssh_key") {
    const key = auth.sshKeyPath?.trim();
    if (!key) throw new RepoImportError("sshKeyPath is required for ssh_key auth");
    // GIT_SSH_COMMAND 由 shell 解析：仅允许安全字符，拒绝 " $ ` \ 换行等 shell 元字符。
    if (!/^[\w@%+=:,./~ -]+$/.test(key)) {
      throw new RepoImportError("sshKeyPath contains unsupported characters");
    }
    if (!existsSync(key)) throw new RepoImportError(`SSH key not found: ${key}`);
    env.GIT_SSH_COMMAND = `ssh -i "${key}" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`;
  }
  return { prefixArgs, env, secrets };
}

export function redactGitSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join("***");
  return out
    .replace(/Authorization:[^\n\r]*/gi, "Authorization: ***")
    .replace(/(https?:\/\/)[^@/\s]+@/gi, "$1***@");
}

function gitFailure(r: ExecResult, secrets: string[]): string {
  if (r.timedOut) return "Timed out while contacting remote";
  return redactGitSecrets(r.stderr.trim() || r.stdout.trim() || "git command failed", secrets).slice(0, 600);
}

// ---------- Verify ----------

export interface VerifyRemoteResult {
  ok: boolean;
  remoteUrl: string;
  repoName: string;
  githubRepo?: string;
  gitlabProjectPath?: string;
  gitlabHostUrl?: string;
  defaultBranch?: string;
  branches: string[];
  latencyMs: number;
  error?: string;
}

export async function verifyGitRemote(input: {
  remoteUrl: string;
  auth?: RemoteGitAuth;
  insecureTls?: boolean;
  knownGitlabHostUrls?: readonly string[];
}): Promise<VerifyRemoteResult> {
  const remoteUrl = normalizeRemoteUrl(input.remoteUrl);
  const gitlab = extractGitlabRemote(remoteUrl, input.knownGitlabHostUrls);
  const inv = buildGitInvocation(input.auth, {
    insecureTls: input.insecureTls,
    defaultTokenUsername: gitlab ? "oauth2" : "x-access-token",
  });
  const base = {
    remoteUrl: sanitizeRemoteUrl(remoteUrl),
    repoName: repoNameFromUrl(remoteUrl),
    githubRepo: extractGithubRepo(remoteUrl),
    ...(gitlab ? { gitlabProjectPath: gitlab.projectPath, gitlabHostUrl: gitlab.hostUrl } : {}),
  };
  const started = Date.now();
  // 语法：ls-remote [opts] <repository> [<patterns>...]；remoteUrl 已拒绝以 "-" 开头，无需 "--"。
  const run = (opts: string[], patterns: string[] = []) =>
    exec("git", [...inv.prefixArgs, "ls-remote", ...opts, remoteUrl, ...patterns], {
      env: inv.env,
      timeoutMs: 15_000,
    });
  const [head, heads] = await Promise.all([run(["--symref"], ["HEAD"]), run(["--heads"])]);
  const latencyMs = Date.now() - started;
  if (head.code !== 0 || heads.code !== 0) {
    return {
      ok: false,
      ...base,
      branches: [],
      latencyMs,
      error: gitFailure(head.code !== 0 ? head : heads, inv.secrets),
    };
  }
  const defaultBranch = /^ref:\s+refs\/heads\/(\S+)\s+HEAD/m.exec(head.stdout)?.[1];
  const branches = heads.stdout
    .split("\n")
    .map((l) => /refs\/heads\/(.+)$/.exec(l.trim())?.[1])
    .filter((b): b is string => Boolean(b));
  return {
    ok: true,
    ...base,
    defaultBranch: defaultBranch ?? branches[0],
    branches,
    latencyMs,
  };
}

// ---------- Clone / Pull ----------

export interface CloneOrPullResult {
  action: "cloned" | "pulled";
  rootPath: string;
  baseBranch: string;
  githubRepo?: string;
  gitlabProjectPath?: string;
  gitlabHostUrl?: string;
}

export async function cloneOrPullGitRemote(input: {
  remoteUrl: string;
  auth?: RemoteGitAuth;
  targetDir: string;
  branch?: string;
  insecureTls?: boolean;
  knownGitlabHostUrls?: readonly string[];
}): Promise<CloneOrPullResult> {
  const remoteUrl = normalizeRemoteUrl(input.remoteUrl);
  const cleanUrl = sanitizeRemoteUrl(remoteUrl);
  const gitlab = extractGitlabRemote(cleanUrl, input.knownGitlabHostUrls);
  const targetDir = input.targetDir?.trim() ? resolve(input.targetDir.trim()) : "";
  if (!targetDir) throw new RepoImportError("targetDir is required");
  const branch = input.branch?.trim() || undefined;
  if (branch && (branch.startsWith("-") || /\s/.test(branch))) {
    throw new RepoImportError("Invalid branch name");
  }
  const inv = buildGitInvocation(input.auth, {
    insecureTls: input.insecureTls,
    defaultTokenUsername: gitlab ? "oauth2" : "x-access-token",
  });
  const git = (args: string[], cwd?: string) =>
    exec("git", [...inv.prefixArgs, ...args], { cwd, env: inv.env, timeoutMs: 600_000 });
  const fail = (r: ExecResult, what: string): never => {
    throw new RepoImportError(`${what}: ${gitFailure(r, inv.secrets)}`, 502);
  };

  const exists = existsSync(targetDir);
  if (exists && !statSync(targetDir).isDirectory()) {
    throw new RepoImportError(`Target is not a directory: ${targetDir}`);
  }
  const isGit = exists && existsSync(join(targetDir, ".git"));
  if (exists && !isGit && readdirSync(targetDir).length > 0) {
    throw new RepoImportError(`Target directory is not empty and not a Git repository: ${targetDir}`);
  }

  let action: "cloned" | "pulled";
  if (isGit) {
    // 已有仓库的 origin 必须与用户验证过的地址一致，避免向其它主机发送凭据或静默拉取错误仓库。
    const originRes = await exec("git", ["-C", targetDir, "config", "--get", "remote.origin.url"], {
      timeoutMs: 10_000,
    });
    const origin = originRes.code === 0 ? sanitizeRemoteUrl(originRes.stdout.trim()) : "";
    const canon = (u: string) =>
      u.replace(/^file:\/\//i, "").replace(/[\\/]+$/, "").replace(/\.git$/i, "").toLowerCase();
    if (!origin || canon(origin) !== canon(cleanUrl)) {
      throw new RepoImportError(
        `Target repository origin (${origin || "none"}) does not match the requested remote (${cleanUrl})`,
      );
    }
    const f = await git(["fetch", "origin"], targetDir);
    if (f.code !== 0) fail(f, "git fetch failed");
    if (branch) {
      const cur = await exec("git", ["-C", targetDir, "rev-parse", "--abbrev-ref", "HEAD"]);
      if (cur.stdout.trim() !== branch) {
        const co = await git(["checkout", branch], targetDir);
        if (co.code !== 0) fail(co, "git checkout failed");
      }
    }
    const p = await git(["pull", "--ff-only"], targetDir);
    if (p.code !== 0) fail(p, "git pull failed");
    action = "pulled";
  } else {
    mkdirSync(dirname(targetDir), { recursive: true });
    const args = ["clone", ...(branch ? ["--branch", branch] : []), "--", remoteUrl, targetDir];
    const c = await git(args);
    if (c.code !== 0) fail(c, "git clone failed");
    // 确保 origin 为无凭据地址。
    await exec("git", ["-C", targetDir, "remote", "set-url", "origin", cleanUrl]);
    action = "cloned";
  }
  const meta = await detectGitLocalMetadata(targetDir, input.knownGitlabHostUrls);
  return {
    action,
    rootPath: realpathSync(targetDir),
    baseBranch: meta.currentBranch ?? branch ?? "main",
    githubRepo: meta.githubRepo ?? extractGithubRepo(cleanUrl),
    gitlabProjectPath: meta.gitlabProjectPath ?? gitlab?.projectPath,
    gitlabHostUrl: meta.gitlabHostUrl ?? gitlab?.hostUrl,
  };
}
