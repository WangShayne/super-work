import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { finalizeAlignedContractFromSelections } from "../src/components/composer/AlignStudioCard.tsx";
import { en } from "../src/locales/en.ts";
import { zh } from "../src/locales/zh.ts";
import type { SpecAlignResult } from "../src/types.ts";

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const ent of entries) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...(await walkFiles(full)));
    } else if (/\.(?:ts|tsx)$/.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("v1.9.5 Web UI Helpers, Guardrails & i18n Parity", () => {
  test("merges multi-round AlignStudio selections and custom notes cleanly into AlignedSpecContract", () => {
    const mockAlignment: SpecAlignResult = {
      round: 2,
      canDeepen: true,
      readyToLaunch: true,
      questions: [
        {
          id: "ui_feedback_states",
          round: 2,
          question: "界面加载态与异常反馈：",
          options: ["补齐加载态与内联错误提示", "仅保留最小提示"],
          recommendedIndex: 0,
        },
      ],
      draftContract: {
        summary: "Round 1 draft",
        decisions: [
          {
            questionId: "scope_boundary",
            question: "确认边界",
            answer: "聚焦 src/components/**",
            round: 1,
          },
        ],
        lockedAllowedPaths: ["src/components/**"],
        acceptanceCriteria: ["Pass typecheck"],
        recommendedRoute: "single_ticket",
        recommendedTemplate: "standard",
        matchedFiles: ["src/components/Button.tsx"],
        alignedAt: "2026-11-30T00:00:00.000Z",
      },
      rationale: "Probed 1 component",
    };

    const { decisions, contract } = finalizeAlignedContractFromSelections(
      mockAlignment,
      { ui_feedback_states: "补齐加载态与内联错误提示" },
      { ui_feedback_states: "错误条支持点击关闭" },
    );

    expect(decisions.length).toBe(2);
    expect(decisions[0]!.questionId).toBe("scope_boundary");
    expect(decisions[1]!.answer).toBe("补齐加载态与内联错误提示 (错误条支持点击关闭)");
    expect(contract.lockedAllowedPaths).toEqual(["src/components/**"]);
    expect(
      contract.acceptanceCriteria.some((c) => c.includes("错误条支持点击关闭")),
    ).toBe(true);
  });

  test("maintains 100% zh / en translation key parity", () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  test("enforces zero window.confirm / window.alert and < 1500 lines across web/src", async () => {
    const srcRoot = join(import.meta.dir, "../src");
    const files = await walkFiles(srcRoot);
    for (const file of files) {
      const content = await readFile(file, "utf8");
      const lineCount = content.split("\n").length;
      expect(lineCount).toBeLessThan(1500);
      expect(content).not.toMatch(/\bwindow\.(?:confirm|alert)\s*\(/);
    }
  });
});
