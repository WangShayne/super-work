import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "./git-command-runner.ts";

export interface AutoReleaseState {
  hasOriginRemote: boolean;
  hasOriginBaseRef: boolean;
  unpushedCommitCount: number;
  divergedFromOrigin: boolean;
  currentVersion?: string;
  nextPatchVersion?: string;
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/** Read-only probe of what an autonomous patch release would publish. Git failures degrade to safe defaults. */
export async function inspectAutoReleaseStateImpl(
  rootRepoPath: string,
  baseBranch: string,
): Promise<AutoReleaseState> {
  const state: AutoReleaseState = {
    hasOriginRemote: false,
    hasOriginBaseRef: false,
    unpushedCommitCount: 0,
    divergedFromOrigin: false,
  };
  const git = (args: string[]) => runGit(args, rootRepoPath).catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));

  state.hasOriginRemote = (await git(["remote", "get-url", "origin"])).exitCode === 0;

  const originRef = `refs/remotes/origin/${baseBranch}`;
  const localRef = `refs/heads/${baseBranch}`;
  state.hasOriginBaseRef = (await git(["show-ref", "--verify", "--quiet", originRef])).exitCode === 0;
  if (state.hasOriginBaseRef) {
    state.divergedFromOrigin = (await git(["merge-base", "--is-ancestor", originRef, localRef])).exitCode !== 0;
    const count = await git(["rev-list", "--count", `${originRef}..${localRef}`]);
    const n = Number.parseInt(count.stdout.trim(), 10);
    state.unpushedCommitCount = count.exitCode === 0 && Number.isFinite(n) ? n : 0;
  } else if (state.hasOriginRemote) {
    state.unpushedCommitCount = 1;
  }

  try {
    const pkg = JSON.parse(await readFile(join(rootRepoPath, "package.json"), "utf8")) as { version?: unknown };
    const current = typeof pkg.version === "string" ? pkg.version.trim() : "";
    const m = SEMVER_RE.exec(current);
    if (m) {
      state.currentVersion = current;
      const [major, minor] = [m[1], m[2]];
      for (let patch = Number(m[3]) + 1; patch < Number(m[3]) + 1000; patch++) {
        const tag = await git(["rev-parse", "--verify", "--quiet", `refs/tags/v${major}.${minor}.${patch}`]);
        if (tag.exitCode !== 0) {
          state.nextPatchVersion = `${major}.${minor}.${patch}`;
          break;
        }
      }
    }
  } catch {
    // no/invalid package.json → no nextPatchVersion; auto-release simply stays disabled
  }
  return state;
}
