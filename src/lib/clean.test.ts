import { describe, expect, it } from "vitest";

import {
  applyCleanResults,
  autoCleanIdsFor,
  cleanedIds,
  defaultSelectedIds,
  isSelectable,
  nextSelectionAfterSystemScan,
  nextSelectionAfterUserScan,
  selectedBytes,
} from "./clean";
import type { CategoryScan, CleanSummary } from "./ipc";
import { DEFAULT_AUTO_CLEAN_CATEGORY_IDS, resolveAutoCleanIds } from "./preferences";

function scan(overrides: Partial<CategoryScan> & { id: string }): CategoryScan {
  return {
    group: "user",
    requiresAdmin: false,
    defaultChecked: true,
    autoClean: true,
    bytes: 0,
    files: 0,
    error: null,
    ...overrides,
  };
}

const userTemp = scan({ id: "user_temp", bytes: 1000, files: 3 });
const browserCache = scan({ id: "browser_cache", bytes: 500, files: 2 });
const recycleBin = scan({ id: "recycle_bin", bytes: 700, files: 1, autoClean: false });
const zeroCategory = scan({ id: "crash_dumps", bytes: 0, files: 0 });
const failedCategory = scan({
  id: "error_reports",
  bytes: 0,
  files: 0,
  error: { code: "recycle_bin_failed" },
});
const systemTemp = scan({
  id: "windows_temp",
  group: "system",
  requiresAdmin: true,
  bytes: 400,
  files: 4,
  autoClean: false,
});
const prefetch = scan({
  id: "prefetch",
  group: "advanced",
  requiresAdmin: true,
  defaultChecked: false,
  bytes: 300,
  files: 1,
  autoClean: false,
});

describe("category selection", () => {
  it("only categories with content and no error are selectable", () => {
    expect(isSelectable(userTemp)).toBe(true);
    expect(isSelectable(zeroCategory)).toBe(false);
    expect(isSelectable(failedCategory)).toBe(false);
  });

  it("default selection uses defaultChecked categories with content", () => {
    expect(defaultSelectedIds([userTemp, browserCache, prefetch, zeroCategory, failedCategory])).toEqual([
      "user_temp",
      "browser_cache",
    ]);
    expect(defaultSelectedIds([systemTemp, prefetch])).toEqual(["windows_temp"]);
  });

  it("sums the bytes of selected selectable categories", () => {
    const selected = new Set(["user_temp", "browser_cache", "zero_crash"]);
    expect(selectedBytes([userTemp, browserCache, zeroCategory], selected)).toBe(1500);
  });

  it("a user scan resets user selections to defaults but keeps valid system selections", () => {
    const previous = new Set(["windows_temp", "recycle_bin"]);
    const next = nextSelectionAfterUserScan(previous, [userTemp, recycleBin], [systemTemp, prefetch]);
    expect([...next].sort()).toEqual(["recycle_bin", "user_temp", "windows_temp"]);
    // A manual scan clears measured system categories, so no system ids survive.
    const afterManual = nextSelectionAfterUserScan(previous, [userTemp, recycleBin], null);
    expect([...afterManual].sort()).toEqual(["recycle_bin", "user_temp"]);
  });

  it("a system scan resets system selections to defaults and keeps user selections", () => {
    const previous = new Set(["user_temp", "recycle_bin"]);
    const next = nextSelectionAfterSystemScan(previous, [userTemp, browserCache, recycleBin], [
      systemTemp,
      prefetch,
    ]);
    expect([...next].sort()).toEqual(["recycle_bin", "user_temp", "windows_temp"]);
    // Unchecked user categories are not re-added and prefetch stays off.
    expect(next.has("browser_cache")).toBe(false);
    expect(next.has("prefetch")).toBe(false);
  });
});

describe("applying clean results", () => {
  const summary: CleanSummary = {
    freedBytes: 1500,
    results: [
      { id: "user_temp", status: "done", freedBytes: 1000, deletedFiles: 3, skippedFiles: 0, error: null },
      { id: "browser_cache", status: "partial", freedBytes: 500, deletedFiles: 1, skippedFiles: 1, error: null },
      {
        id: "windows_temp",
        status: "failed",
        freedBytes: 0,
        deletedFiles: 0,
        skippedFiles: 0,
        error: { code: "elevation_cancelled" },
      },
    ],
  };

  it("zeros cleaned rows and leaves failed ones untouched", () => {
    const scans = [userTemp, browserCache, systemTemp];
    const updated = applyCleanResults(scans, summary);
    expect(updated?.map((item) => [item.id, item.bytes])).toEqual([
      ["user_temp", 0],
      ["browser_cache", 0],
      ["windows_temp", 400],
    ]);
    expect(applyCleanResults(null, summary)).toBeNull();
  });

  it("reports which ids leave the selection", () => {
    expect(cleanedIds(summary)).toEqual(["user_temp", "browser_cache"]);
  });

  it("keeps cancelled categories untouched and out of the cleaned set", () => {
    const cancelledSummary: CleanSummary = {
      freedBytes: 1000,
      cancelled: true,
      results: [
        {
          id: "user_temp",
          status: "done",
          freedBytes: 1000,
          deletedFiles: 3,
          skippedFiles: 0,
          error: null,
        },
        {
          id: "browser_cache",
          status: "cancelled",
          freedBytes: 0,
          deletedFiles: 0,
          skippedFiles: 0,
          error: null,
        },
      ],
    };
    const updated = applyCleanResults([userTemp, browserCache], cancelledSummary);
    expect(updated?.map((item) => [item.id, item.bytes])).toEqual([
      ["user_temp", 0],
      ["browser_cache", 500],
    ]);
    expect(cleanedIds(cancelledSummary)).toEqual(["user_temp"]);
  });
});

describe("scheduled auto-clean", () => {
  const scans = [userTemp, browserCache, recycleBin, zeroCategory, failedCategory, systemTemp];

  it("cleans only allowed user categories with content by default (Recycle Bin stays untouched)", () => {
    const allowed = resolveAutoCleanIds(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
    expect(autoCleanIdsFor(scans, allowed)).toEqual(["user_temp", "browser_cache"]);
  });

  it("includes the Recycle Bin only when the user opted in, and never system categories", () => {
    const allowed = resolveAutoCleanIds([...DEFAULT_AUTO_CLEAN_CATEGORY_IDS, "recycle_bin", "windows_temp"]);
    expect(allowed).not.toContain("windows_temp");
    expect(autoCleanIdsFor(scans, allowed)).toEqual(["user_temp", "browser_cache", "recycle_bin"]);
  });

  it("skips categories with errors or nothing to clean", () => {
    const allowed = resolveAutoCleanIds(DEFAULT_AUTO_CLEAN_CATEGORY_IDS);
    expect(autoCleanIdsFor([zeroCategory, failedCategory], allowed)).toEqual([]);
  });
});
