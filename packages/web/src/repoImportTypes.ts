import type { RepoAutoDetectResult, RepoConfig } from "./types.ts";

// v1.8.4 repo import API types (re-exported from types.ts).
export interface RepoGitMeta {
  isGitRepo: boolean;
  currentBranch?: string;
  githubRepo?: string;
  gitlabProjectPath?: string;
  gitlabHostUrl?: string;
}
export type RemoteGitAuth =
  | { mode: "system" }
  | { mode: "token"; username?: string; token: string }
  | { mode: "ssh_key"; sshKeyPath: string };
export interface PickDirectoryResponse {
  cancelled: boolean;
  unsupported?: boolean;
  path?: string;
  message?: string;
  defaultParentDir: string;
}
export interface BrowseDirEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
}
export interface BrowseDirsResponse {
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  entries: BrowseDirEntry[];
  defaultParentDir: string;
}
export interface VerifyRemoteResponse {
  ok: boolean;
  remoteUrl: string;
  repoName: string;
  githubRepo?: string;
  gitlabProjectPath?: string;
  gitlabHostUrl?: string;
  matchedGitlabConnectionName?: string;
  defaultBranch?: string;
  branches: string[];
  latencyMs: number;
  error?: string;
  suggestedTargetDir: string;
}
export interface CloneOrPullResponse {
  repo: RepoConfig;
  action: "cloned" | "pulled";
  detected: RepoAutoDetectResult;
}
