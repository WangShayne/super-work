import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  encodeQrMatrix,
  parseCrossRepoMentions,
  renderQrSvg,
  type RepoConfig,
} from "@super-work/core";
import { en } from "../src/locales/en.ts";
import { zh } from "../src/locales/zh.ts";

async function walkSourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const ent of entries) {
    if (ent.name === "dist" || ent.name === "node_modules") continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...(await walkSourceFiles(full)));
    } else if (/\.(?:ts|tsx)$/.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("v2.0.0 Web UI Helpers, QR Encoder, Guardrails & i18n Parity", () => {
  test("encodes scannable ISO/IEC 18004 QR matrices and crisp SVG for Tailscale/LAN URLs", () => {
    const url = "http://100.92.14.8:4318/?pairCode=pck_0123456789abcdef0123456789abcdef";
    const matrix = encodeQrMatrix(url);
    expect(matrix.length).toBeGreaterThanOrEqual(29);
    // Top-left 7x7 finder pattern outer corners are dark
    expect(matrix[0]![0]).toBe(true);
    expect(matrix[0]![6]).toBe(true);
    expect(matrix[6]![0]).toBe(true);
    expect(matrix[3]![3]).toBe(true);

    const svg = renderQrSvg(url);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg.includes("Pocket Pairing QR Code")).toBe(true);
  });

  test("parses cross-repo @repo:path and @repo/path mentions accurately", () => {
    const mockRepos = [
      { id: "r1", name: "api-server" },
      { id: "r2", name: "admin-web" },
    ] as RepoConfig[];
    const mentions = parseCrossRepoMentions(
      "Update @api-server:src/orders.ts and @admin-web/src/components/Table.tsx!",
      mockRepos,
    );
    expect(mentions.length).toBe(2);
    expect(mentions[0]!.repoId).toBe("r1");
    expect(mentions[0]!.pathPattern).toBe("src/orders.ts");
    expect(mentions[1]!.repoId).toBe("r2");
    expect(mentions[1]!.pathPattern).toBe("src/components/Table.tsx");
  });

  test("maintains 100% zh / en translation key parity", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
  });

  test("enforces zero window.confirm / window.alert, type-only core imports in web, and < 1500 lines across monorepo", async () => {
    const webSrc = join(import.meta.dir, "../src");
    const webFiles = await walkSourceFiles(webSrc);
    for (const f of webFiles) {
      const content = await readFile(f, "utf8");
      expect(content.includes("window.confirm(")).toBe(false);
      expect(content.includes("window.alert(")).toBe(false);
      // Web must never import runtime code from @super-work/core (only `import type`)
      const badRuntimeImport = /^\s*import\s+(?!type\b)[^;]*from\s+["']@super-work\/core/m.test(
        content,
      );
      expect(badRuntimeImport).toBe(false);
    }

    const packagesDir = join(import.meta.dir, "../..");
    for (const pkg of ["core", "drivers", "server", "cli", "web"]) {
      const srcFiles = await walkSourceFiles(join(packagesDir, pkg, "src"));
      for (const f of srcFiles) {
        expect(/^v\d+/i.test(basename(f))).toBe(false);
        const lineCount = (await readFile(f, "utf8")).split("\n").length;
        expect(lineCount).toBeLessThan(1500);
      }
      const testFiles = await walkSourceFiles(join(packagesDir, pkg, "test"));
      for (const f of testFiles) {
        expect(/^v\d+/i.test(basename(f))).toBe(false);
      }
    }
  });
});
