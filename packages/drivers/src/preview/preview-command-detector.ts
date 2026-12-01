// v1.9.5 Filesystem zero-config preview command detector for isolated worktrees & monorepos.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type InferredPreviewCommand,
  type PackageScriptRunner,
  inferPreviewCommandFromPackageJson,
} from "@super-work/core";

const MONOREPO_WEB_CANDIDATES = [
  "packages/web",
  "apps/web",
  "apps/frontend",
  "packages/frontend",
  "packages/app",
  "apps/app",
  "web",
  "frontend",
  "client",
];

function detectRunner(dir: string): PackageScriptRunner {
  if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))) {
    return "bun";
  }
  if (existsSync(join(dir, "pnpm-lock.yaml"))) {
    return "pnpm";
  }
  if (existsSync(join(dir, "yarn.lock"))) {
    return "yarn";
  }
  if (existsSync(join(dir, "package-lock.json"))) {
    return "npm";
  }
  return Bun.which("bun") ? "bun" : "npm";
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | null> {
  if (!existsSync(filePath)) return null;
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function detectWorktreePreviewCommand(
  worktreePath: string,
  rootRepoPath?: string,
): Promise<InferredPreviewCommand | null> {
  const runner = detectRunner(worktreePath) || (rootRepoPath ? detectRunner(rootRepoPath) : "bun");

  const rootPkg = await readJsonSafe(join(worktreePath, "package.json"));
  if (rootPkg) {
    const direct = inferPreviewCommandFromPackageJson({ pkg: rootPkg, runner });
    if (direct) {
      return direct;
    }
  }

  for (const subdir of MONOREPO_WEB_CANDIDATES) {
    const subPkg = await readJsonSafe(join(worktreePath, subdir, "package.json"));
    if (!subPkg) continue;
    const subInferred = inferPreviewCommandFromPackageJson({
      pkg: subPkg,
      runner,
      subdir,
    });
    if (subInferred) {
      return subInferred;
    }
  }

  // Fallback for plain static HTML projects (e.g. index.html or public/index.html)
  const staticRoot = existsSync(join(worktreePath, "index.html"))
    ? "."
    : existsSync(join(worktreePath, "public/index.html"))
      ? "public"
      : existsSync(join(worktreePath, "dist/index.html"))
        ? "dist"
        : null;
  if (staticRoot && Bun.which("bun")) {
    const inlineScript = `const root=${JSON.stringify(staticRoot)};const p=Number(process.env.SUPER_WORK_PREVIEW_PORT||process.env.PORT||4173);Bun.serve({hostname:"127.0.0.1",port:p,async fetch(req){let u=new URL(req.url).pathname;if(u==="/")u="/index.html";const f=Bun.file(root+u);if(await f.exists())return new Response(f);const idx=Bun.file(root+"/index.html");if(await idx.exists())return new Response(idx);return new Response("Not Found",{status:404});}});`;
    return {
      command: `bun -e ${JSON.stringify(inlineScript)}`,
      frameworkHint: "static-html",
    };
  }

  return null;
}
