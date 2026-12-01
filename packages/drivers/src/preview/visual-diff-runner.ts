// v1.9.5 On-demand Before vs After pixel visual comparison runner for Live Preview Pod 2.0.
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  newId,
  nowIso,
  type ArtifactStore,
  type PreviewProvider,
  type RepoConfig,
  type SpillArtifact,
  type StateStore,
  type Ticket,
  type TicketVisualDiffReport,
} from "@super-work/core";
import { runCdpBrowserCheck } from "../browser/cdp-browser-check.ts";
import { comparePngVisualDiff } from "../browser/png-visual-diff.ts";
import { runGit } from "../workspace/git-command-runner.ts";
import { linkRepoNodeModulesImpl } from "../workspace/git-node-modules-links.ts";
import { detectWorktreePreviewCommand } from "./preview-command-detector.ts";

export type UrlScreenshotCaptureFn = (input: {
  baseUrl: string;
  routePath: string;
  viewportWidth: number;
  viewportHeight: number;
}) => Promise<Uint8Array>;

export const defaultCdpScreenshotCapture: UrlScreenshotCaptureFn = async (input) => {
  const res = await runCdpBrowserCheck(input.baseUrl, {
    enabled: true,
    paths: [input.routePath],
    viewportWidth: input.viewportWidth,
    viewportHeight: input.viewportHeight,
    timeoutMs: 15_000,
  });
  const first = res.rawScreenshots[0];
  if (!first || first.bytes.length === 0) {
    throw new Error(
      res.summary.skippedReason ||
        res.summary.summary ||
        `Failed to capture screenshot at ${input.baseUrl}${input.routePath}`,
    );
  }
  return first.bytes;
};

async function waitUntilPreviewReady(
  previewProvider: PreviewProvider,
  previewId: string,
   repoId: string,
  timeoutMs = 15_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const list = await previewProvider.listPreviews(repoId);
    const found = list.find((s) => s.id === previewId);
    if (!found) {
      throw new Error(`Preview session ${previewId} disappeared before becoming ready.`);
    }
    if (found.status === "ready") {
      return found.url;
    }
    if (found.status === "failed" || found.status === "stopped") {
      throw new Error(
        found.error || `Preview failed to start: ${found.outputTail.slice(-300)}`,
      );
    }
    await new Promise<void>((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for preview ${previewId} to become ready.`);
}

async function persistPngArtifact(
  stateStore: StateStore,
  artifactStore: ArtifactStore,
  ticketId: string,
  kind: "screenshot" | "visual_diff",
  _filename: string,
  summary: string,
  bytes: Uint8Array,
): Promise<SpillArtifact> {
  if (!artifactStore.writeBinarySpill) {
    throw new Error("ArtifactStore does not support binary PNG spills.");
  }
  const artifact = await artifactStore.writeBinarySpill(
    { ticketId, kind, summary, ext: "png" },
    bytes,
  );
  await stateStore.saveArtifact(artifact);
  return artifact;
}

export async function captureTicketBeforeAfterVisualDiff(input: {
  ticket: Ticket;
  repo: RepoConfig;
  dataDir: string;
  stateStore: StateStore;
  artifactStore: ArtifactStore;
  previewProvider: PreviewProvider;
  routePath?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  captureScreenshot?: UrlScreenshotCaptureFn;
  onTicketUpdated?: (ticket: Ticket) => void;
}): Promise<TicketVisualDiffReport> {
  const { ticket, repo, dataDir, stateStore, artifactStore, previewProvider } = input;
  const capture = input.captureScreenshot ?? defaultCdpScreenshotCapture;
  const routePath =
    input.routePath && input.routePath.trim()
      ? input.routePath.trim().startsWith("/")
        ? input.routePath.trim()
        : `/${input.routePath.trim()}`
      : "/";
  const viewportWidth = Math.max(320, Math.min(2560, input.viewportWidth ?? 1280));
  const viewportHeight = Math.max(240, Math.min(2000, input.viewportHeight ?? 800));

  const afterWorktreePath =
    ticket.worktreePath && existsSync(ticket.worktreePath) ? ticket.worktreePath : repo.rootPath;
  const explicitCmd = repo.previewCommand?.trim() || repo.smokeCheck?.startCommand?.trim() || "";
  const detectedAfter = !explicitCmd
    ? await detectWorktreePreviewCommand(afterWorktreePath, repo.rootPath)
    : null;
  const afterCommand = explicitCmd || detectedAfter?.command || "";
  if (!afterCommand) {
    throw new Error(
      `Could not determine preview command for '${repo.name}'. Configure previewCommand in Repository Settings.`,
    );
  }

  // Determine baseline git ref: baseBranch while on ticket branch, or parent commit if already merged
  const baseRefCandidate =
    afterWorktreePath === repo.rootPath && ticket.mergedCommitSha
      ? `${ticket.mergedCommitSha}~1`
      : ticket.targetBranch || repo.baseBranch;
  const revRes = await runGit(["rev-parse", "--verify", baseRefCandidate], repo.rootPath);
  const baselineSha =
    revRes.exitCode === 0 && revRes.stdout.trim()
      ? revRes.stdout.trim()
      : (await runGit(["rev-parse", "HEAD"], repo.rootPath)).stdout.trim();

  // 1. Start / reuse AFTER preview and capture screenshot
  const afterSession = await previewProvider.startPreview({
    repoId: repo.id,
    ticketId: ticket.id,
    label: `${ticket.title} (After)`,
    worktreePath: afterWorktreePath,
    command: afterCommand,
    autoDetectedCommand: Boolean(detectedAfter),
    frameworkHint: detectedAfter?.frameworkHint,
    ttlMinutes: 15,
  });
  const afterUrl =
    afterSession.status === "ready"
      ? afterSession.url
      : await waitUntilPreviewReady(previewProvider, afterSession.id, repo.id);
  const afterPng = await capture({
    baseUrl: afterUrl,
    routePath,
    viewportWidth,
    viewportHeight,
  });

  // 2. Materialize ephemeral detached baseline worktree, start BEFORE preview & capture screenshot
  const baselinesRoot = join(dataDir, "preview-baselines");
  await mkdir(baselinesRoot, { recursive: true });
  const baselineDir = join(baselinesRoot, `${ticket.id}_${Date.now()}`);
  let baselinePreviewId: string | null = null;
  let beforePng: Uint8Array;

  try {
    const wtAdd = await runGit(
      ["worktree", "add", "--detach", baselineDir, baselineSha],
      repo.rootPath,
    );
    if (wtAdd.exitCode !== 0) {
      throw new Error(`Failed preparing baseline worktree (${baselineSha.slice(0, 8)}): ${wtAdd.stderr}`);
    }
    await linkRepoNodeModulesImpl(repo.rootPath, baselineDir);

    const detectedBefore = !explicitCmd
      ? await detectWorktreePreviewCommand(baselineDir, repo.rootPath)
      : null;
    const beforeCommand = explicitCmd || detectedBefore?.command || afterCommand;
    const beforeSession = await previewProvider.startPreview({
      repoId: repo.id,
      ticketId: `${ticket.id}__baseline`,
      label: `${ticket.title} (Baseline ${baselineSha.slice(0, 7)})`,
      worktreePath: baselineDir,
      command: beforeCommand,
      autoDetectedCommand: Boolean(detectedBefore),
      frameworkHint: detectedBefore?.frameworkHint,
      ttlMinutes: 3,
    });
    baselinePreviewId = beforeSession.id;
    const beforeUrl =
      beforeSession.status === "ready"
        ? beforeSession.url
        : await waitUntilPreviewReady(previewProvider, beforeSession.id, repo.id);
    beforePng = await capture({
      baseUrl: beforeUrl,
      routePath,
      viewportWidth,
      viewportHeight,
    });
  } finally {
    if (baselinePreviewId) {
      await previewProvider.stopPreview(baselinePreviewId).catch(() => {});
    }
    await runGit(["worktree", "remove", "--force", baselineDir], repo.rootPath).catch(() => {});
    await rm(baselineDir, { recursive: true, force: true }).catch(() => {});
  }

  // 3. Compute pixel visual diff & persist PNG SpillArtifacts
  const cmp = comparePngVisualDiff(beforePng, afterPng);
  const stamp = Date.now();
  const pct = (cmp.diffRatio * 100).toFixed(2);
  const [beforeArt, afterArt, diffArt] = await Promise.all([
    persistPngArtifact(
      stateStore,
      artifactStore,
      ticket.id,
      "screenshot",
      `vdiff_${stamp}_before.png`,
      `Before (${baselineSha.slice(0, 7)}) ${routePath} ${viewportWidth}x${viewportHeight}`,
      beforePng,
    ),
    persistPngArtifact(
      stateStore,
      artifactStore,
      ticket.id,
      "screenshot",
      `vdiff_${stamp}_after.png`,
      `After (${ticket.branchName ?? "worktree"}) ${routePath} ${viewportWidth}x${viewportHeight}`,
      afterPng,
    ),
    persistPngArtifact(
      stateStore,
      artifactStore,
      ticket.id,
      "visual_diff",
      `vdiff_${stamp}_diff.png`,
      `Visual diff on ${routePath}: ${pct}% changed (${cmp.diffPixels}/${cmp.totalPixels} px)`,
      cmp.diffPngBytes,
    ),
  ]);

  const report: TicketVisualDiffReport = {
    id: newId("vdf"),
    ticketId: ticket.id,
    repoId: repo.id,
    routePath,
    viewport: { width: viewportWidth, height: viewportHeight },
    baselineCommitSha: baselineSha,
    currentLabel: ticket.branchName ?? "worktree",
    diffRatio: cmp.diffRatio,
    changedPixels: cmp.diffPixels,
    totalPixels: cmp.totalPixels,
    beforeArtifactId: beforeArt.id,
    afterArtifactId: afterArt.id,
    diffArtifactId: diffArt.id,
    createdAt: nowIso(),
  };

  const fresh = (await stateStore.getTicket(ticket.id)) ?? ticket;
  const updatedTicket: Ticket = {
    ...fresh,
    inlineMemory: {
      ...fresh.inlineMemory,
      visualDiffReports: [...(fresh.inlineMemory.visualDiffReports ?? []), report].slice(-10),
    },
    updatedAt: report.createdAt,
  };
  await stateStore.saveTicket(updatedTicket);
  input.onTicketUpdated?.(updatedTicket);

  return report;
}
