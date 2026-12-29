import { describe, expect, it } from "vitest";

import {
  DEFAULT_AUTO_CLEAN_CATEGORY_IDS,
  parseAutoCleanCategoriesValue,
  parseExclusionsValue,
  resolveAutoCleanIds,
  checkExclusionInput,
  normalizeBackgroundInterval,
  normalizeExclusionPath,
  normalizeLargeThreshold,
} from "./preferences";

describe("preference normalizers", () => {
  it("background interval accepts only supported hours", () => {
    expect(normalizeBackgroundInterval(null)).toBe(3);
    expect(normalizeBackgroundInterval("6")).toBe(6);
    expect(normalizeBackgroundInterval(24)).toBe(24);
    expect(normalizeBackgroundInterval("7")).toBe(3);
    expect(normalizeBackgroundInterval(undefined)).toBe(3);
  });

  it("large file threshold accepts only supported values", () => {
    expect(normalizeLargeThreshold(null)).toBe(100);
    expect(normalizeLargeThreshold("50")).toBe(50);
    expect(normalizeLargeThreshold(500)).toBe(500);
    expect(normalizeLargeThreshold(1000)).toBe(1000);
    expect(normalizeLargeThreshold(42)).toBe(100);
  });
});

describe("auto-clean categories", () => {
  it("default set excludes the Recycle Bin", () => {
    expect(parseAutoCleanCategoriesValue(undefined)).toEqual(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
    expect(parseAutoCleanCategoriesValue(undefined)).not.toContain("recycle_bin");
    expect(parseAutoCleanCategoriesValue(undefined)).toContain("user_temp");
    expect(parseAutoCleanCategoriesValue({})).toEqual(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
  });

  it("drops unknown ids, de-duplicates and restores registry order", () => {
    expect(
      parseAutoCleanCategoriesValue(["inet_cache", "nonsense", "recycle_bin", "inet_cache", "prefetch"]),
    ).toEqual(["recycle_bin", "inet_cache"]);
  });

  it("resolves only allowed ids in registry order", () => {
    expect(resolveAutoCleanIds(["browser_cache", "windows_temp", "user_temp", "user_temp"])).toEqual([
      "user_temp",
      "browser_cache",
    ]);
  });
});

describe("exclusions", () => {
  it("normalizes absolute folder paths like the Rust side", () => {
    expect(normalizeExclusionPath("C:/Temp/Keep/")).toBe("c:\\temp\\keep");
    expect(normalizeExclusionPath('  "C:\\Temp\\Keep" ')).toBe("c:\\temp\\keep");
    expect(normalizeExclusionPath("C:\\Temp\\..\\Windows\\.\\Logs")).toBe("c:\\windows\\logs");
    expect(normalizeExclusionPath("C:\\")).toBe("c:");
    expect(normalizeExclusionPath("Temp\\Keep")).toBeNull();
    expect(normalizeExclusionPath("\\\\server\\share")).toBeNull();
    expect(normalizeExclusionPath("C:\\Temp\\*")).toBeNull();
    expect(normalizeExclusionPath("C:\\Temp?")).toBeNull();
    expect(normalizeExclusionPath("C:\\Users\\me\\100% done")).toBe("c:\\users\\me\\100% done");
    expect(normalizeExclusionPath("   ")).toBeNull();
  });

  it("validates new exclusions", () => {
    expect(checkExclusionInput("C:/Temp/Keep", [])).toEqual({ ok: true, path: "c:\\temp\\keep" });
    expect(checkExclusionInput("C:\\", [])).toEqual({ ok: false, reason: "root" });
    expect(checkExclusionInput("relative", [])).toEqual({ ok: false, reason: "invalid" });
    expect(checkExclusionInput("c:\\temp\\keep", ["c:\\temp\\keep"])).toEqual({
      ok: false,
      reason: "duplicate",
    });
  });

  it("parses exclusion arrays defensively", () => {
    expect(parseExclusionsValue(undefined)).toEqual([]);
    expect(parseExclusionsValue("not array")).toEqual([]);
    expect(
      parseExclusionsValue(["C:\\Temp\\Keep", "c:/temp/keep", "C:\\", "bad", 42, "C:\\Games\\Cache"]),
    ).toEqual(["c:\\temp\\keep", "c:\\games\\cache"]);
  });
});
