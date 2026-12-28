import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_AUTO_CLEAN_CATEGORY_IDS,
  LARGE_THRESHOLD_STORAGE_KEY,
  AUTO_CLEAN_CATEGORIES_STORAGE_KEY,
  AUTO_CLEAN_STORAGE_KEY,
  EXCLUSIONS_STORAGE_KEY,
  checkExclusionInput,
  normalizeAutoScan,
  normalizeBackgroundInterval,
  normalizeExclusionPath,
  normalizeLargeThreshold,
  parseAutoCleanCategories,
  parseExclusions,
  readAutoCleanCategories,
  readAutoCleanSetting,
  readExclusions,
  readLargeThresholdMb,
  resolveAutoCleanIds,
  writeAutoCleanCategories,
  writeAutoCleanSetting,
  writeExclusions,
  writeLargeThresholdMb,
} from "./preferences";

afterEach(() => {
  localStorage.clear();
});

describe("flag preferences", () => {
  it("autoScan is on unless explicitly turned off", () => {
    expect(normalizeAutoScan(null)).toBe(true);
    expect(normalizeAutoScan("on")).toBe(true);
    expect(normalizeAutoScan("off")).toBe(false);
  });

  it("background interval accepts only supported hours", () => {
    expect(normalizeBackgroundInterval(null)).toBe(3);
    expect(normalizeBackgroundInterval("6")).toBe(6);
    expect(normalizeBackgroundInterval(24)).toBe(24);
    expect(normalizeBackgroundInterval("7")).toBe(3);
    expect(normalizeBackgroundInterval(undefined)).toBe(3);
  });
});

describe("auto-clean preferences", () => {
  it("scheduled auto-clean is off by default", () => {
    expect(readAutoCleanSetting()).toBe(false);
    writeAutoCleanSetting(true);
    expect(localStorage.getItem(AUTO_CLEAN_STORAGE_KEY)).toBe("on");
    expect(readAutoCleanSetting()).toBe(true);
    writeAutoCleanSetting(false);
    expect(readAutoCleanSetting()).toBe(false);
  });

  it("default auto-clean set excludes the Recycle Bin", () => {
    expect(parseAutoCleanCategories(null)).toEqual(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
    expect(parseAutoCleanCategories(null)).not.toContain("recycle_bin");
    expect(parseAutoCleanCategories(null)).toContain("user_temp");
    expect(parseAutoCleanCategories("not json")).toEqual(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
    expect(parseAutoCleanCategories('{"a":1}')).toEqual(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
  });

  it("drops unknown ids, de-duplicates and restores registry order", () => {
    expect(
      parseAutoCleanCategories(
        JSON.stringify(["inet_cache", "nonsense", "recycle_bin", "inet_cache", "prefetch"]),
      ),
    ).toEqual(["recycle_bin", "inet_cache"]);
  });

  it("resolves only allowed ids in registry order", () => {
    expect(resolveAutoCleanIds(["browser_cache", "windows_temp", "user_temp", "user_temp"])).toEqual([
      "user_temp",
      "browser_cache",
    ]);
  });

  it("persists through localStorage", () => {
    expect(readAutoCleanCategories()).toEqual(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
    writeAutoCleanCategories(["recycle_bin", "user_temp", "unknown"]);
    expect(JSON.parse(localStorage.getItem(AUTO_CLEAN_CATEGORIES_STORAGE_KEY) ?? "[]")).toEqual([
      "user_temp",
      "recycle_bin",
    ]);
    expect(readAutoCleanCategories()).toEqual(["user_temp", "recycle_bin"]);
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

  it("parses stored exclusions defensively", () => {
    expect(parseExclusions(null)).toEqual([]);
    expect(parseExclusions("not json")).toEqual([]);
    expect(
      parseExclusions(
        JSON.stringify(["C:\\Temp\\Keep", "c:/temp/keep", "C:\\", "bad", 42, "C:\\Games\\Cache"]),
      ),
    ).toEqual(["c:\\temp\\keep", "c:\\games\\cache"]);
  });

  it("persists exclusions", () => {
    expect(readExclusions()).toEqual([]);
    writeExclusions(["c:\\temp\\keep"]);
    expect(JSON.parse(localStorage.getItem(EXCLUSIONS_STORAGE_KEY) ?? "[]")).toEqual([
      "c:\\temp\\keep",
    ]);
    expect(readExclusions()).toEqual(["c:\\temp\\keep"]);
  });
});

describe("large file threshold", () => {
  it("accepts only the supported thresholds", () => {
    expect(normalizeLargeThreshold(null)).toBe(100);
    expect(normalizeLargeThreshold("50")).toBe(50);
    expect(normalizeLargeThreshold(500)).toBe(500);
    expect(normalizeLargeThreshold(1000)).toBe(1000);
    expect(normalizeLargeThreshold(42)).toBe(100);
    expect(readLargeThresholdMb()).toBe(100);
    writeLargeThresholdMb(500);
    expect(localStorage.getItem(LARGE_THRESHOLD_STORAGE_KEY)).toBe("500");
    expect(readLargeThresholdMb()).toBe(500);
  });
});
