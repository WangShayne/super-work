// v1.9.5 Pure SKILL.md frontmatter parser & per-ticket relevance matcher (max 2 auto skills).
import type { DiscoveredSkillSummary, RepoConfig } from "./types.ts";

const META_SWARM_ONLY_SKILLS = new Set(["swarm_monitor", "swarm_pane", "omc-reference"]);

export function parseSkillMarkdownFrontmatter(
  raw: string,
  fallbackName: string,
): { name: string; description: string; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      name: fallbackName,
      description: normalized.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.trim().slice(0, 220) ?? "",
      body: normalized.trim(),
    };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx < 0) {
    return { name: fallbackName, description: "", body: normalized.trim() };
  }
  const yamlBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trim();
  let name = fallbackName;
  let description = "";

  const lines = yamlBlock.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const match = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    let val = match[2]!.trim().replace(/^["']|["']$/g, "");
    if ((val === "|" || val === ">") && i + 1 < lines.length) {
      const folded: string[] = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1]!)) {
        i += 1;
        folded.push(lines[i]!.trim());
      }
      val = folded.join(" ");
    }
    if (key === "name" && val) name = val;
    if (key === "description" && val) description = val;
  }

  return { name, description: description.slice(0, 360), body };
}

function tokenizeSkillQuery(text: string): string[] {
  const lower = text.toLowerCase();
  const ascii = lower
    .split(/[^a-z0-9_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const cjk = text.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  const expanded: string[] = [...ascii, ...cjk];

  // Cross-lingual domain expansion so Chinese prompts match English skill names/descriptions
  if (/(?:前端|界面|样式|组件|视觉|布局|弹窗|页面|按钮|响应式)/.test(text)) {
    expanded.push("frontend", "ui", "ux", "styling", "design", "component", "responsive");
  }
  if (/(?:测试|单测|红绿|回归)/.test(text)) {
    expanded.push("tdd", "test", "integration");
  }
  if (/(?:排查|报错|故障|卡死|变慢|性能|异常|修复)/.test(text)) {
    expanded.push("diagnose", "debug", "bug", "regression", "performance");
  }
  if (/(?:重构|解耦|架构|模块|接口设计)/.test(text)) {
    expanded.push("codebase", "module", "interface", "architecture", "domain");
  }
  if (/(?:审查|评审|规范)/.test(text)) {
    expanded.push("review", "standards");
  }
  if (/(?:文档|手册|教程)/.test(text)) {
    expanded.push("technical", "writing", "documentation");
  }
  return Array.from(new Set(expanded));
}

export function selectSkillsForTicket(input: {
  availableSkills: DiscoveredSkillSummary[];
  title: string;
  description: string;
  allowedPaths?: string[];
  explicitSkillIds?: string[];
  repo?: Pick<RepoConfig, "skillsEnabled" | "pinnedSkillIds" | "disabledSkillIds">;
  maxAutoSkills?: number;
}): DiscoveredSkillSummary[] {
  const maxAuto = Math.max(0, Math.min(4, input.maxAutoSkills ?? 2));
  const explicitSet = new Set((input.explicitSkillIds ?? []).map((s) => s.trim()).filter(Boolean));
  if (input.repo?.skillsEnabled === false && explicitSet.size === 0) {
    return [];
  }

  const disabledSet = new Set((input.repo?.disabledSkillIds ?? []).map((s) => s.trim()));
  const pinnedSet = new Set((input.repo?.pinnedSkillIds ?? []).map((s) => s.trim()).filter(Boolean));
  const combinedText = `${input.title}\n${input.description}\n${(input.allowedPaths ?? []).join(" ")}`;
  const lowerPrompt = combinedText.toLowerCase();
  const queryTokens = tokenizeSkillQuery(combinedText);

  // Detect explicit `$skill-name` tokens in prompt text
  for (const m of combinedText.matchAll(/\$([a-zA-Z0-9][a-zA-Z0-9_-]{1,48})/g)) {
    const token = m[1]!.toLowerCase();
    const hit = input.availableSkills.find(
      (s) => s.id.toLowerCase() === token || s.name.toLowerCase() === token,
    );
    if (hit) explicitSet.add(hit.id);
  }

  const chosen: DiscoveredSkillSummary[] = [];
  const chosenIds = new Set<string>();

  // 1. Explicit & repo-pinned skills always take priority
  for (const skill of input.availableSkills) {
    if (explicitSet.has(skill.id) || explicitSet.has(skill.name)) {
      chosen.push(skill);
      chosenIds.add(skill.id);
    } else if (pinnedSet.has(skill.id) && !disabledSet.has(skill.id)) {
      chosen.push(skill);
      chosenIds.add(skill.id);
    }
  }

  if (maxAuto === 0) {
    return chosen.slice(0, 4);
  }

  // 2. Score remaining candidates and auto-attach at most `maxAuto` (default 2) high-signal skills
  const scored: Array<{ skill: DiscoveredSkillSummary; score: number }> = [];
  for (const skill of input.availableSkills) {
    if (chosenIds.has(skill.id) || disabledSet.has(skill.id)) continue;
    if (META_SWARM_ONLY_SKILLS.has(skill.name) || META_SWARM_ONLY_SKILLS.has(skill.id)) continue;

    const hay = `${skill.name} ${skill.description} ${(skill.tags ?? []).join(" ")}`.toLowerCase();
    let keywordScore = 0;

    if (lowerPrompt.includes(skill.name.toLowerCase())) {
      keywordScore += 8;
    }
    for (const tok of queryTokens) {
      if (skill.name.toLowerCase().split(/[-_]/).includes(tok)) {
        keywordScore += 3;
      } else if (hay.includes(tok)) {
        keywordScore += 1.5;
      }
    }

    const score = keywordScore > 0 ? keywordScore + (skill.scope === "repo" ? 5 : 0) : 0;

    if (score >= 4.5) {
      scored.push({ skill, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || (a.skill.scope === "repo" ? -1 : 1));
  for (const item of scored.slice(0, maxAuto)) {
    chosen.push(item.skill);
  }

  return chosen.slice(0, Math.max(chosen.length, maxAuto + explicitSet.size + pinnedSet.size)).slice(0, 5);
}
