import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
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
    const size = matrix.length;
    expect(size).toBeGreaterThanOrEqual(29);
    // Top-left 7x7 finder pattern outer corners are dark
    expect(matrix[0]![0]).toBe(true);
    expect(matrix[0]![6]).toBe(true);
    expect(matrix[6]![0]).toBe(true);
    expect(matrix[3]![3]).toBe(true);

    // Mandatory ISO/IEC 18004 Dark Module at (size - 8, 8) MUST remain dark (never overwritten by format bits)
    expect(matrix[size - 8]![8]).toBe(true);

    // Format Information for ECC-L (01) + Mask 0 (000) = 0x77c4 (MSB bit 14 = 1 at (8,0)/(size-1,8), LSB bit 0 = 0 at (0,8)/(8,size-1))
    const expectedFmt = 0x77c4;
    const topLeftCoords: Array<[number, number]> = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    const splitCoords: Array<[number, number]> = [
      [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
      [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
    ];
    for (let idx = 0; idx < 15; idx++) {
      const expectedBit = ((expectedFmt >>> (14 - idx)) & 1) === 1;
      const [r1, c1] = topLeftCoords[idx]!;
      const [r2, c2] = splitCoords[idx]!;
      expect(matrix[r1]![c1]).toBe(expectedBit);
      expect(matrix[r2]![c2]).toBe(expectedBit);
    }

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

  test("ships WebAPK-compliant PWA manifest (192/512 PNG icons, separate any/maskable purposes) and Service Worker", async () => {
    const publicDir = join(import.meta.dir, "../public");
    const manifestRaw = await readFile(join(publicDir, "manifest.webmanifest"), "utf8");
    const manifest = JSON.parse(manifestRaw) as {
      id?: string;
      scope?: string;
      display?: string;
      icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };
    expect(manifest.id).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    const icons = manifest.icons ?? [];
    // Must include 192x192 and 512x512 raster PNG icons and NEVER combine "any maskable" in one entry
    expect(icons.some((i) => i.type === "image/png" && i.sizes === "192x192" && i.purpose === "any")).toBe(true);
    expect(icons.some((i) => i.type === "image/png" && i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(icons.some((i) => i.type === "image/png" && i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);
    expect(icons.some((i) => i.purpose === "any maskable")).toBe(false);
    expect(existsSync(join(publicDir, "icon-192.png"))).toBe(true);
    expect(existsSync(join(publicDir, "icon-512.png"))).toBe(true);
    expect(existsSync(join(publicDir, "sw.js"))).toBe(true);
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
