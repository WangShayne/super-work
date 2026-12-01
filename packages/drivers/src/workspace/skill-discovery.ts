// v1.9.5 Filesystem scanner & loader for repo AGENTS.md/CLAUDE.md and repo/global SKILL.md packs.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  type DiscoveredSkillSummary,
  type RepoConfig,
  type SkillSourceScope,
  parseSkillMarkdownFrontmatter,
  selectSkillsForTicket,
} from "@super-work/core";

const MAX_REPO_GUIDE_CHARS = 2_600;
const MAX_SKILL_BODY_CHARS = 3_000;

interface CachedSkillCatalog {
  expiresAt: number;
  skills: DiscoveredSkillSummary[];
}

const catalogCache = new Map<string, CachedSkillCatalog>();

async function scanSkillDir(
  dirPath: string,
  scope: SkillSourceScope,
): Promise<DiscoveredSkillSummary[]> {
  if (!existsSync(dirPath)) return [];
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
  const out: DiscoveredSkillSummary[] = [];

  for (const ent of entries) {
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    if (ent.name.startsWith(".")) continue;
    const skillFile = join(dirPath, ent.name, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    try {
      const raw = await readFile(skillFile, "utf8");
      const parsed = parseSkillMarkdownFrontmatter(raw.slice(0, 4_000), ent.name);
      out.push({
        id: `${scope}:${ent.name}`,
        name: parsed.name || ent.name,
        description: parsed.description,
        scope,
        sourcePath: resolve(skillFile),
      });
    } catch {
      // Skip unreadable skill folder
    }
  }
  return out;
}

export async function discoverAvailableSkills(options?: {
  rootRepoPath?: string;
  globalSkillsDir?: string;
  bypassCache?: boolean;
}): Promise<DiscoveredSkillSummary[]> {
  const globalDir =
    options?.globalSkillsDir !== undefined
      ? options.globalSkillsDir
      : join(homedir(), ".agents", "skills");
  const cacheKey = `${options?.rootRepoPath ?? ""}::${globalDir}`;
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = catalogCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.skills;
    }
  }

  const repoSkills: DiscoveredSkillSummary[] = [];
  if (options?.rootRepoPath && existsSync(options.rootRepoPath)) {
    const [dotAgents, dotClaude] = await Promise.all([
      scanSkillDir(join(options.rootRepoPath, ".agents", "skills"), "repo"),
      scanSkillDir(join(options.rootRepoPath, ".claude", "skills"), "repo"),
    ]);
    const seenRepoNames = new Set<string>();
    for (const s of [...dotAgents, ...dotClaude]) {
      const key = s.name.toLowerCase();
      if (seenRepoNames.has(key)) continue;
      seenRepoNames.add(key);
      repoSkills.push(s);
    }
  }

  const globalSkills = globalDir ? await scanSkillDir(globalDir, "global") : [];
  const repoNameSet = new Set(repoSkills.map((s) => s.name.toLowerCase()));
  const merged = [
    ...repoSkills,
    ...globalSkills.filter((g) => !repoNameSet.has(g.name.toLowerCase())),
  ];

  catalogCache.set(cacheKey, { expiresAt: now + 5_000, skills: merged });
  return merged;
}

export async function loadRepoAgentGuidelines(worktreeOrRepoPath: string): Promise<string> {
  const candidates = ["AGENTS.md", "CLAUDE.md"];
  const blocks: string[] = [];
  for (const filename of candidates) {
    const p = join(worktreeOrRepoPath, filename);
    if (!existsSync(p)) continue;
    try {
      const text = (await readFile(p, "utf8")).trim();
      if (!text) continue;
      const clipped =
        text.length <= MAX_REPO_GUIDE_CHARS
          ? text
          : `${text.slice(0, MAX_REPO_GUIDE_CHARS)}\n…(truncated)`;
      blocks.push(`### Repository ${filename}\n${clipped}`);
    } catch {
      // ignore
    }
  }
  return blocks.join("\n\n");
}

export async function buildTicketSkillsPromptPack(input: {
  repo: RepoConfig;
  worktreePath?: string;
  title: string;
  description: string;
  allowedPaths?: string[];
  explicitSkillIds?: string[];
  globalSkillsDir?: string;
}): Promise<{ formattedContext: string; matchedSkills: DiscoveredSkillSummary[] }> {
  const targetDir = input.worktreePath && existsSync(input.worktreePath)
    ? input.worktreePath
    : input.repo.rootPath;

  const [repoGuide, availableSkills] = await Promise.all([
    input.repo.skillsEnabled === false ? Promise.resolve("") : loadRepoAgentGuidelines(targetDir),
    discoverAvailableSkills({
      rootRepoPath: targetDir,
      globalSkillsDir: input.globalSkillsDir,
    }),
  ]);

  const matchedSkills = selectSkillsForTicket({
    availableSkills,
    title: input.title,
    description: input.description,
    allowedPaths: input.allowedPaths,
    explicitSkillIds: input.explicitSkillIds,
    repo: input.repo,
    maxAutoSkills: 2,
  });

  const skillSections: string[] = [];
  for (const skill of matchedSkills) {
    try {
      const raw = await readFile(skill.sourcePath, "utf8");
      const parsed = parseSkillMarkdownFrontmatter(raw, basename(skill.sourcePath));
      const body =
        parsed.body.length <= MAX_SKILL_BODY_CHARS
          ? parsed.body
          : `${parsed.body.slice(0, MAX_SKILL_BODY_CHARS)}\n…(truncated)`;
      skillSections.push(
        `### Skill: ${skill.name} (${skill.scope})\n${skill.description ? `> ${skill.description}\n\n` : ""}${body}`,
      );
    } catch {
      // Skip unreadable skill file
    }
  }

  const formattedContext = [repoGuide, ...skillSections].filter(Boolean).join("\n\n");
  return { formattedContext, matchedSkills };
}
