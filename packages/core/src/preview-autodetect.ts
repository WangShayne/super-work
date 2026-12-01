// v1.9.5 Zero-config preview command inference from package.json — pure, browser/node safe.

export type PackageScriptRunner = "bun" | "pnpm" | "yarn" | "npm";

export interface InferredPreviewCommand {
  command: string;
  frameworkHint: string;
}

function formatScriptRun(
  runner: PackageScriptRunner,
  scriptName: string,
  extraArgs: string,
  subdir?: string,
): string {
  const cdPrefix = subdir ? `cd ${JSON.stringify(subdir)} && ` : "";
  const trimmedArgs = extraArgs.trim();
  if (!trimmedArgs) {
    return `${cdPrefix}${runner} run ${scriptName}`;
  }
  if (runner === "npm") {
    return `${cdPrefix}npm run ${scriptName} -- ${trimmedArgs}`;
  }
  return `${cdPrefix}${runner} run ${scriptName} ${trimmedArgs}`;
}

export function isSupervisorDevScript(rawScript: string): boolean {
  return /(?:concurrently|npm-run-all|run-p|turbo\s+run|lerna\s+run|nx\s+run-many|scripts\/dev\b)/i.test(
    rawScript,
  );
}

export function inferPreviewCommandFromPackageJson(input: {
  pkg: Record<string, unknown>;
  runner: PackageScriptRunner;
  subdir?: string;
}): InferredPreviewCommand | null {
  const scripts =
    input.pkg.scripts && typeof input.pkg.scripts === "object"
      ? (input.pkg.scripts as Record<string, unknown>)
      : {};
  const deps = {
    ...(input.pkg.dependencies && typeof input.pkg.dependencies === "object"
      ? (input.pkg.dependencies as Record<string, unknown>)
      : {}),
    ...(input.pkg.devDependencies && typeof input.pkg.devDependencies === "object"
      ? (input.pkg.devDependencies as Record<string, unknown>)
      : {}),
  };

  const getScript = (name: string): string =>
    typeof scripts[name] === "string" ? String(scripts[name]).trim() : "";

  const devScript = getScript("dev");
  const serveScript = getScript("serve");
  const startScript = getScript("start");
  const previewScript = getScript("preview");

  // Skip composite supervisor scripts at root so caller can inspect web workspace packages first
  if (devScript && isSupervisorDevScript(devScript) && !input.subdir) {
    return null;
  }

  const combined = `${devScript} ${serveScript} ${startScript} ${previewScript}`.toLowerCase();

  // 1. Vite (React, Vue, Svelte, Solid, Vanilla Vite)
  if (/\bvite\b/.test(combined) || "vite" in deps) {
    const targetScript =
      devScript && /\bvite\b/i.test(devScript)
        ? "dev"
        : previewScript && /\bvite\b/i.test(previewScript)
          ? "preview"
          : devScript
            ? "dev"
            : "";
    if (targetScript) {
      const frameworkHint =
        "vue" in deps
          ? "vite-vue"
          : "svelte" in deps || "@sveltejs/kit" in deps
            ? "sveltekit"
            : "react" in deps
              ? "vite-react"
              : "vite";
      return {
        command: formatScriptRun(
          input.runner,
          targetScript,
          "--port $SUPER_WORK_PREVIEW_PORT --host 127.0.0.1",
          input.subdir,
        ),
        frameworkHint,
      };
    }
  }

  // 2. Next.js
  if (/\bnext\b/.test(combined) || "next" in deps) {
    const targetScript = devScript ? "dev" : startScript ? "start" : "";
    if (targetScript) {
      return {
        command: formatScriptRun(
          input.runner,
          targetScript,
          "-p $SUPER_WORK_PREVIEW_PORT -H 127.0.0.1",
          input.subdir,
        ),
        frameworkHint: "next",
      };
    }
  }

  // 3. Nuxt
  if (/\bnuxt\b/.test(combined) || "nuxt" in deps) {
    const targetScript = devScript ? "dev" : previewScript ? "preview" : "";
    if (targetScript) {
      return {
        command: formatScriptRun(
          input.runner,
          targetScript,
          "--port $SUPER_WORK_PREVIEW_PORT --host 127.0.0.1",
          input.subdir,
        ),
        frameworkHint: "nuxt",
      };
    }
  }

  // 4. Astro
  if (/\bastro\b/.test(combined) || "astro" in deps) {
    const targetScript = devScript ? "dev" : previewScript ? "preview" : "";
    if (targetScript) {
      return {
        command: formatScriptRun(
          input.runner,
          targetScript,
          "--port $SUPER_WORK_PREVIEW_PORT --host 127.0.0.1",
          input.subdir,
        ),
        frameworkHint: "astro",
      };
    }
  }

  // 5. Vue CLI (@vue/cli-service)
  if (/vue-cli-service/.test(combined) || "@vue/cli-service" in deps) {
    const targetScript = serveScript ? "serve" : devScript ? "dev" : "";
    if (targetScript) {
      return {
        command: formatScriptRun(
          input.runner,
          targetScript,
          "--port $SUPER_WORK_PREVIEW_PORT --host 127.0.0.1",
          input.subdir,
        ),
        frameworkHint: "vue-cli",
      };
    }
  }

  // 6. Create React App (react-scripts)
  if (/react-scripts/.test(combined) || "react-scripts" in deps) {
    if (startScript) {
      const cdPrefix = input.subdir ? `cd ${JSON.stringify(input.subdir)} && ` : "";
      return {
        command: `${cdPrefix}BROWSER=none HOST=127.0.0.1 PORT=$SUPER_WORK_PREVIEW_PORT ${input.runner} run start`,
        frameworkHint: "cra",
      };
    }
  }

  // 7. Generic web/HTTP server script (PORT=$SUPER_WORK_PREVIEW_PORT already injected by WorktreePreviewManager)
  if (devScript && !isSupervisorDevScript(devScript)) {
    return {
      command: formatScriptRun(input.runner, "dev", "", input.subdir),
      frameworkHint: input.runner,
    };
  }
  if (startScript) {
    return {
      command: formatScriptRun(input.runner, "start", "", input.subdir),
      frameworkHint: input.runner,
    };
  }

  return null;
}
