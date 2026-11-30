import { describe, expect, test } from "bun:test";
import { en } from "../src/locales/en.ts";
import { zh } from "../src/locales/zh.ts";
import {
  detectActiveAtToken,
  extractTrackableExternalUrls,
  replaceActiveAtToken,
} from "../src/utils/richContextHelpers.ts";

describe("v1.9.0 Web UI Helpers & i18n Parity", () => {
  test("detects @file tokens at cursor while ignoring emails and @super-work", () => {
    const text = "Fix layout in @packages/web/src/Hero";
    const tok = detectActiveAtToken(text, text.length);
    expect(tok).toEqual({
      start: 14,
      end: text.length,
      query: "packages/web/src/Hero",
    });

    const replaced = replaceActiveAtToken(text, tok!, "packages/web/src/components/HeroComposer.tsx");
    expect(replaced.nextText).toBe("Fix layout in @packages/web/src/components/HeroComposer.tsx ");

    expect(detectActiveAtToken("email foo@bar.com", 17)).toBeNull();
    expect(detectActiveAtToken("ping @super-work", 16)).toBeNull();
  });

  test("extracts GitHub Issue/PR and GitLab Issue/MR URLs cleanly", () => {
    const sample =
      "See https://github.com/WangShayne/super-work/issues/12 and https://gitlab.corp.co/group/sub/app/-/merge_requests/34.";
    expect(extractTrackableExternalUrls(sample)).toEqual([
      "https://github.com/WangShayne/super-work/issues/12",
      "https://gitlab.corp.co/group/sub/app/-/merge_requests/34",
    ]);
  });

  test("maintains 100% zh / en translation key parity", () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    expect(zhKeys).toEqual(enKeys);
  });
});
