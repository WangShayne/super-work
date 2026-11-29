import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { RepoConfig, RepoStarterContext, RepoStarterExample } from "@super-work/core";
import { runGit } from "./git-command-runner.ts";

const CODE_EXT_RE = /\.(?:vue|tsx?|jsx?|py|go|rs|java|rb|svelte|astro)$/i;
const TEST_FILE_RE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".super-work",
  "vendor",
  "target",
]);

function bumpPatchSemver(version?: string): string | undefined {
  const clean = (version ?? "").trim().replace(/^v/i, "");
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return undefined;
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

async function collectSampleFiles(
  rootAbs: string,
  maxFiles = 8,
): Promise<{ sourceFiles: string[]; testFiles: string[] }> {
  const sourceFiles: string[] = [];
  const testFiles: string[] = [];

  const walk = async (dirAbs: string, depth: number): Promise<void> => {
    if (depth > 4 || (sourceFiles.length >= maxFiles && testFiles.length >= 4)) return;
    let entries: import("node:fs").Dirent[] = [];
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    // Sort deterministically, prioritizing src/packages/components/test
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        await walk(join(dirAbs, entry.name), depth + 1);
      } else if (entry.isFile() && CODE_EXT_RE.test(entry.name)) {
        const rel = relative(rootAbs, join(dirAbs, entry.name)).replace(/\\/g, "/");
        if (TEST_FILE_RE.test(rel)) {
          if (testFiles.length < 4) testFiles.push(rel);
        } else if (sourceFiles.length < maxFiles) {
          sourceFiles.push(rel);
        }
      }
    }
  };

  // Prefer scanning packages/* or src/* first so representative core modules appear first
  for (const preferred of ["src", "packages", "apps", "lib", "test", "tests"]) {
    const sub = join(rootAbs, preferred);
    if (existsSync(sub)) {
      await walk(sub, 1);
    }
  }
  if (sourceFiles.length === 0) {
    await walk(rootAbs, 0);
  }

  return { sourceFiles, testFiles };
}

function deriveScopeFromFile(relPath?: string): string[] | undefined {
  if (!relPath) return undefined;
  const parts = relPath.split("/").filter(Boolean);
  if ((parts[0] === "packages" || parts[0] === "apps") && parts[1]) {
    return [`${parts[0]}/${parts[1]}/**`];
  }
  if (parts[0] && parts.length > 1) {
    return [`${parts[0]}/**`];
  }
  return undefined;
}

export async function scanRepoStarterContext(repo: RepoConfig): Promise<RepoStarterContext> {
  const rootAbs = resolve(repo.rootPath);
  let currentVersion: string | undefined;
  let primaryTestCommand = repo.verificationCommands?.find((c) => /test/i.test(c));
  let primaryBuildCommand = repo.verificationCommands?.find((c) => /build|typecheck/i.test(c));
  const stackTags: string[] = [];

  const pkgPath = join(rootAbs, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
        version?: unknown;
        workspaces?: unknown;
        scripts?: Record<string, unknown>;
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
      };
      if (typeof pkg.version === "string" && pkg.version.trim()) {
        currentVersion = pkg.version.trim();
      }
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if ("vue" in deps) stackTags.push("Vue");
      if ("react" in deps) stackTags.push("React");
      if ("typescript" in deps || existsSync(join(rootAbs, "tsconfig.json"))) stackTags.push("TypeScript");
      if ("vite" in deps) stackTags.push("Vite");
      if ("webpack" in deps) stackTags.push("Webpack");
      if (Array.isArray(pkg.workspaces)) stackTags.push("Monorepo");

      const runner = existsSync(join(rootAbs, "bun.lock")) || existsSync(join(rootAbs, "bun.lockb"))
        ? "bun"
        : existsSync(join(rootAbs, "pnpm-lock.yaml"))
          ? "pnpm"
          : existsSync(join(rootAbs, "yarn.lock"))
            ? "yarn"
            : "npm";
      const scripts = pkg.scripts ?? {};
      if (!primaryTestCommand && typeof scripts.test === "string") {
        primaryTestCommand = runner === "bun" ? "bun test" : `${runner} run test`;
      }
      if (!primaryBuildCommand && typeof scripts.build === "string") {
        primaryBuildCommand = `${runner} run build`;
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  if (!currentVersion && existsSync(join(rootAbs, ".git"))) {
    const tagRes = await runGit(["describe", "--tags", "--abbrev=0"], rootAbs);
    if (tagRes.exitCode === 0 && tagRes.stdout.trim()) {
      currentVersion = tagRes.stdout.trim().replace(/^v/i, "");
    }
  }

  const nextPatchVersion = bumpPatchSemver(currentVersion) ?? "0.1.1";
  const { sourceFiles, testFiles } = await collectSampleFiles(rootAbs);
  const primaryFile = sourceFiles[0] ?? "src/index.ts";
  const secondaryFile = sourceFiles[1] ?? primaryFile;
  const primaryTestFile = testFiles[0];
  const testCmd = primaryTestCommand ?? repo.verificationCommands?.[0] ?? "npm test";
  const buildCmd = primaryBuildCommand ?? testCmd;
  const primaryScope = deriveScopeFromFile(primaryFile);
  const combinedScope = Array.from(
    new Set([...(primaryScope ?? []), ...(primaryTestFile ? deriveScopeFromFile(primaryTestFile) ?? [] : [])]),
  );

  const stackSummary = stackTags.length > 0 ? stackTags.join(" · ") : repo.baseBranch;

  const examples: RepoStarterExample[] = [
    {
      id: "bug_edge_case",
      category: "bug",
      labelZh: `修复 ${primaryFile.split("/").pop()} 边界异常`,
      labelEn: `Fix ${primaryFile.split("/").pop()} edge case`,
      promptZh: [
        `- 现象：\`${primaryFile}\` 在极端输入或重复触发场景下状态处理异常`,
        `- 涉及模块：\`${primaryFile}\`${primaryTestFile ? `、\`${primaryTestFile}\`` : ""}`,
        `- 期望行为：修复边界状态并在回归单测中覆盖，确保 \`${testCmd}\` 全部通过`,
      ].join("\n"),
      promptEn: [
        `- Symptom: \`${primaryFile}\` mishandles edge-case input or repeated invocation`,
        `- Affected files: \`${primaryFile}\`${primaryTestFile ? `, \`${primaryTestFile}\`` : ""}`,
        `- Expected: Fix the edge case with regression test coverage and pass \`${testCmd}\``,
      ].join("\n"),
      ...(combinedScope.length > 0 ? { scopePaths: combinedScope } : {}),
    },
    {
      id: "bug_build_compat",
      category: "bug",
      labelZh: `排查构建与回归测试问题 (${buildCmd})`,
      labelEn: `Fix build/regression issue (${buildCmd})`,
      promptZh: [
        `- 现象：检查 \`${secondaryFile}\` 相关的类型/运行时兼容性隐患`,
        `- 复现步骤：运行 \`${buildCmd}\` 与 \`${testCmd}\``,
        `- 期望行为：消除潜在报错并补充对应断言，保持公开接口向后兼容`,
      ].join("\n"),
      promptEn: [
        `- Symptom: Investigate type/runtime compatibility issue around \`${secondaryFile}\``,
        `- Repro: Run \`${buildCmd}\` and \`${testCmd}\``,
        `- Expected: Resolve issues cleanly with tests while preserving public API compatibility`,
      ].join("\n"),
      ...(deriveScopeFromFile(secondaryFile) ? { scopePaths: deriveScopeFromFile(secondaryFile) } : {}),
    },
    {
      id: "feature_capability",
      category: "feature",
      labelZh: `扩展 ${primaryFile.split("/").pop()} 功能与测试`,
      labelEn: `Extend ${primaryFile.split("/").pop()} + tests`,
      promptZh: [
        `- 目标功能：在 \`${primaryFile}\` 中新增可配置能力并完善类型/文档说明`,
        `- 交互/接口：保持现有默认行为不变，新增参数提供合理默认值`,
        `- 验收标准：${primaryTestFile ? `在 \`${primaryTestFile}\` 补充覆盖用例，` : "补充单元测试，"}通过 \`${testCmd}\` 与 \`${buildCmd}\``,
      ].join("\n"),
      promptEn: [
        `- Goal: Add configurable capability in \`${primaryFile}\` with clean types/docs`,
        `- Interface: Keep existing defaults intact; add sensible defaults for new options`,
        `- Acceptance: ${primaryTestFile ? `Add tests in \`${primaryTestFile}\` and ` : "Add unit tests and "}pass \`${testCmd}\` & \`${buildCmd}\``,
      ].join("\n"),
      ...(combinedScope.length > 0 ? { scopePaths: combinedScope } : {}),
    },
    {
      id: "feature_docs_dx",
      category: "feature",
      labelZh: `补齐 ${repo.name} 类型/文档与示例`,
      labelEn: `Improve ${repo.name} types/docs & demo`,
      promptZh: [
        `- 目标功能：基于 \`${primaryFile}\` 当前导出接口完善调用示例与类型提示`,
        `- 交互/接口：不破坏既有调用方，确保代码示例可直接运行`,
        `- 验收标准：通过 \`${testCmd}\` 校验`,
      ].join("\n"),
      promptEn: [
        `- Goal: Enhance usage examples and type hints matching \`${primaryFile}\` exports`,
        `- Interface: Zero breaking changes for existing callers`,
        `- Acceptance: Pass \`${testCmd}\``,
      ].join("\n"),
    },
    {
      id: "refactor_modular",
      category: "refactor",
      labelZh: `解耦 ${primaryFile.split("/").pop()} 内部逻辑（零行为变更）`,
      labelEn: `Modularize ${primaryFile.split("/").pop()} (behavior-preserving)`,
      promptZh: [
        `- 目标模块：\`${primaryFile}\``,
        `- 重构方向：抽离可复用纯函数/子模块、消除重复分支，提升可读性与可测性`,
        `- 不变量（不得破坏）：所有公开导出签名与外部行为 100% 保持不变，\`${testCmd}\` 全绿`,
      ].join("\n"),
      promptEn: [
        `- Target: \`${primaryFile}\``,
        `- Direction: Extract pure helpers, remove duplicated branches, and improve readability`,
        `- Invariants: 100% identical public exports and runtime behavior; \`${testCmd}\` passes`,
      ].join("\n"),
      ...(primaryScope ? { scopePaths: primaryScope } : {}),
    },
    {
      id: "release_direct",
      category: "release",
      labelZh: `直接发布 v${nextPatchVersion}（整理合并提交并打 Tag）`,
      labelEn: `Direct release v${nextPatchVersion} (squash, tag & push)`,
      promptZh: `- 整理当前 ${repo.baseBranch} 分支已交付改动，升级版本号至 v${nextPatchVersion}，打 Tag 并推送远端`,
      promptEn: `- Consolidate delivered changes on ${repo.baseBranch}, bump version to v${nextPatchVersion}, create tag, and push to remote`,
      suggestedVersion: nextPatchVersion,
    },
    {
      id: "release_changelog",
      category: "release",
      labelZh: `更新 CHANGELOG 后发布 v${nextPatchVersion}`,
      labelEn: `Update CHANGELOG & release v${nextPatchVersion}`,
      promptZh: [
        `- 根据近期提交补齐 CHANGELOG.md 的 v${nextPatchVersion} 变更摘要`,
        `- 完成验证门禁 \`${testCmd}\` 后执行 v${nextPatchVersion} 版本发布`,
      ].join("\n"),
      promptEn: [
        `- Update CHANGELOG.md with v${nextPatchVersion} highlights from recent commits`,
        `- Verify \`${testCmd}\` and release v${nextPatchVersion}`,
      ].join("\n"),
      suggestedVersion: nextPatchVersion,
    },
  ];

  return {
    repoId: repo.id,
    repoName: repo.name,
    stackSummary,
    currentVersion,
    nextPatchVersion,
    primaryTestCommand: testCmd,
    primaryBuildCommand: buildCmd,
    samplePaths: [...sourceFiles.slice(0, 4), ...testFiles.slice(0, 2)],
    examples,
  };
}
