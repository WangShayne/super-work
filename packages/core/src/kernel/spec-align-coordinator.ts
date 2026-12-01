// v1.9.5 Kernel coordinator for Progressive Spec Alignment (Module 1).
import { buildProgressiveSpecAlignment } from "../align-studio.ts";
import type { SpecAlignInput, SpecAlignResult } from "../types.ts";
import type { KernelCoordinatorContext } from "./context.ts";
import { syncRepoContractOp } from "./contract-playbook-coordinator.ts";
import { resolveEffectiveIntakeRepoId } from "./cross-repo-coordinator.ts";

export async function alignSpecOp(
  ctx: KernelCoordinatorContext,
  input: SpecAlignInput,
): Promise<SpecAlignResult> {
  const effectiveRepoId = await resolveEffectiveIntakeRepoId(ctx.stateStore, {
    repoId: input.repoId,
    requirement: input.requirement,
  });
  await syncRepoContractOp(ctx, effectiveRepoId);
  const repo = await ctx.stateStore.getRepo(effectiveRepoId);
  if (!repo) {
    throw new Error(`Repository not found: ${effectiveRepoId}`);
  }

  const cleanTitle =
    input.title?.trim() ||
    input.requirement
      .trim()
      .split("\n")[0]
      ?.replace(/^[-*#\s]+/, "")
      .slice(0, 72) ||
    "Task Alignment";

  const [repoStructure, playbookEntries, casebookEntries, probeContext] = await Promise.all([
    ctx.workspace.getRepoStructureSummary
      ? ctx.workspace.getRepoStructureSummary(repo.rootPath).catch(() => undefined)
      : Promise.resolve(undefined),
    ctx.stateStore.listPlaybookEntries(repo.id, { onlyEnabled: true }),
    ctx.stateStore.listCasebookEntries(repo.id, { includeReverted: false }),
    ctx.workspace.runRepoPreProbe
      ? ctx.workspace
          .runRepoPreProbe(
            repo.rootPath,
            `${cleanTitle}\n${input.requirement}\n${(input.mentionedPaths ?? []).join(" ")}`,
            repo.forbiddenPaths,
          )
          .catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  const symbolSeedPaths =
    input.mentionedPaths && input.mentionedPaths.length > 0
      ? input.mentionedPaths
      : probeContext?.matchedFiles.slice(0, 4);
  const symbolImpact =
    symbolSeedPaths && symbolSeedPaths.length > 0 && ctx.workspace.analyzeSymbolImpact
      ? await ctx.workspace
          .analyzeSymbolImpact(repo.rootPath, symbolSeedPaths)
          .catch(() => undefined)
      : undefined;

  return buildProgressiveSpecAlignment({
    repo,
    title: cleanTitle,
    requirement: input.requirement,
    round: input.round,
    priorDecisions: input.priorDecisions,
    requestDeeperRound: input.requestDeeperRound,
    mentionedPaths: input.mentionedPaths,
    repoStructure,
    probeContext,
    symbolImpact: symbolImpact ?? undefined,
    casebookEntries,
    playbookEntries,
  });
}
