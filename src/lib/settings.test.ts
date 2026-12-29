import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";

import {
  DEFAULT_SETTINGS,
  applyLegacySettings,
  loadSettings,
  normalizeSettings,
  parseSettingsImport,
  saveSettings,
  type Settings,
} from "./settings";

const mockInvoke = vi.mocked(invoke);

describe("settings defaults and normalization", () => {
  beforeEach(() => {
    localStorage.clear();
    mockInvoke.mockReset();
  });

  it("has sane defaults", () => {
    expect(DEFAULT_SETTINGS.language).toBe("auto");
    expect(DEFAULT_SETTINGS.theme).toBe("system");
    expect(DEFAULT_SETTINGS.autoScan).toBe(true);
    expect(DEFAULT_SETTINGS.autoAppUpdates).toBe(true);
    expect(DEFAULT_SETTINGS.backgroundChecks).toBe(true);
    expect(DEFAULT_SETTINGS.backgroundIntervalHours).toBe(3);
    expect(DEFAULT_SETTINGS.startMinimized).toBe(true);
    expect(DEFAULT_SETTINGS.autoClean).toBe(false);
    expect(DEFAULT_SETTINGS.autoCleanCategories).not.toContain("recycle_bin");
    expect(DEFAULT_SETTINGS.exclusions).toEqual([]);
    expect(DEFAULT_SETTINGS.largeFileThresholdMb).toBe(100);
  });

  it("validates and fills partial or corrupted input", () => {
    const settings = normalizeSettings({
      language: "de-DE",
      theme: "neon",
      autoScan: false,
      backgroundIntervalHours: 7,
      autoClean: true,
      autoCleanCategories: ["windows_temp", "browser_cache", "user_temp", "browser_cache", "nope"],
      exclusions: ["C:/Temp/Keep/", "relative", "C:/TEMP/KEEP", "D:\\Games\\Cache", "C:\\"],
      largeFileThresholdMb: 42,
    });
    expect(settings.language).toBe("de");
    expect(settings.theme).toBe("system");
    expect(settings.autoScan).toBe(false);
    expect(settings.backgroundIntervalHours).toBe(3);
    expect(settings.autoClean).toBe(true);
    expect(settings.autoCleanCategories).toEqual(["user_temp", "browser_cache"]);
    expect(settings.exclusions).toEqual(["c:\\temp\\keep", "d:\\games\\cache"]);
    expect(settings.largeFileThresholdMb).toBe(100);
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings("garbage")).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({})).toEqual(DEFAULT_SETTINGS);
  });
});

describe("legacy localStorage migration", () => {
  beforeEach(() => {
    localStorage.clear();
    mockInvoke.mockReset();
  });

  it("maps old localStorage values over base settings", () => {
    localStorage.setItem("rinse.lang", "pl");
    localStorage.setItem("rinse.theme", "dark");
    localStorage.setItem("rinse.autoScan", "off");
    localStorage.setItem("rinse.autoAppUpdates", "off");
    localStorage.setItem("rinse.backgroundChecks", "off");
    localStorage.setItem("rinse.backgroundIntervalHours", "12");
    localStorage.setItem("rinse.startMinimized", "off");
    localStorage.setItem("rinse.autoClean", "on");
    localStorage.setItem(
      "rinse.autoCleanCategories",
      JSON.stringify(["recycle_bin", "user_temp", "nope"]),
    );
    localStorage.setItem("rinse.exclusions", JSON.stringify(["C:/Temp/Keep/", "bad"]));
    localStorage.setItem("rinse.largeFileThresholdMb", "500");
    const { settings, hadLegacy } = applyLegacySettings(DEFAULT_SETTINGS);
    expect(hadLegacy).toBe(true);
    expect(settings.language).toBe("pl");
    expect(settings.theme).toBe("dark");
    expect(settings.autoScan).toBe(false);
    expect(settings.autoAppUpdates).toBe(false);
    expect(settings.backgroundChecks).toBe(false);
    expect(settings.backgroundIntervalHours).toBe(12);
    expect(settings.startMinimized).toBe(false);
    expect(settings.autoClean).toBe(true);
    expect(settings.autoCleanCategories).toEqual(["user_temp", "recycle_bin"]);
    expect(settings.exclusions).toEqual(["c:\\temp\\keep"]);
    expect(settings.largeFileThresholdMb).toBe(500);
  });

  it("reports no legacy data when storage is empty", () => {
    const { settings, hadLegacy } = applyLegacySettings(DEFAULT_SETTINGS);
    expect(hadLegacy).toBe(false);
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });

  it("migrates once through loadSettings, saves and removes the old keys", async () => {
    localStorage.setItem("rinse.theme", "dark");
    localStorage.setItem("rinse.autoScan", "off");
    localStorage.setItem("rinse.backgroundIntervalHours", "12");
    mockInvoke.mockResolvedValueOnce(DEFAULT_SETTINGS);
    mockInvoke.mockImplementationOnce(async (_cmd, args) => (args as { settings: unknown }).settings);

    const loaded = await loadSettings();
    expect(loaded.theme).toBe("dark");
    expect(loaded.autoScan).toBe(false);
    expect(loaded.backgroundIntervalHours).toBe(12);
    expect(mockInvoke).toHaveBeenNthCalledWith(1, "get_settings");
    expect(mockInvoke).toHaveBeenNthCalledWith(2, "save_settings", { settings: loaded });
    expect(localStorage.getItem("rinse.theme")).toBeNull();
    expect(localStorage.getItem("rinse.autoScan")).toBeNull();
    expect(localStorage.getItem("rinse.backgroundIntervalHours")).toBeNull();
    expect(localStorage.getItem("rinse.settingsMigrated")).toBe("1");

    // Second launch: already migrated, no save call even if a legacy key reappears.
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValueOnce({ ...DEFAULT_SETTINGS, theme: "light" });
    localStorage.setItem("rinse.theme", "dark");
    const second = await loadSettings();
    expect(second.theme).toBe("light");
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith("get_settings");
  });
});

describe("settings import validation and saving", () => {
  beforeEach(() => {
    localStorage.clear();
    mockInvoke.mockReset();
  });

  it("accepts Rinse settings objects and rejects non-objects or invalid shapes", () => {
    expect(parseSettingsImport('{"theme":"dark"}')).toEqual({ theme: "dark" });
    expect(parseSettingsImport('{"autoCleanCategories":["user_temp"]}')).toEqual({
      autoCleanCategories: ["user_temp"],
    });
    expect(parseSettingsImport("not json")).toBeNull();
    expect(parseSettingsImport("[]")).toBeNull();
    expect(parseSettingsImport('"text"')).toBeNull();
    expect(parseSettingsImport("{}")).toBeNull();
    expect(parseSettingsImport('{"unrelated":true}')).toBeNull();
    expect(parseSettingsImport('{"theme":5}')).toBeNull();
    expect(parseSettingsImport('{"autoScan":"yes"}')).toBeNull();
    expect(parseSettingsImport('{"exclusions":"bad"}')).toBeNull();
    expect(parseSettingsImport('{"autoCleanCategories":"bad"}')).toBeNull();
  });

  it("saveSettings normalizes and persists through the Rust command", async () => {
    mockInvoke.mockImplementationOnce(async (_cmd, args) => (args as { settings: unknown }).settings);
    const saved = await saveSettings({
      ...DEFAULT_SETTINGS,
      language: "fr-FR" as unknown as Settings["language"],
      exclusions: ["C:/Temp/Keep/"],
    });
    expect(saved.language).toBe("fr");
    expect(saved.exclusions).toEqual(["c:\\temp\\keep"]);
    expect(mockInvoke).toHaveBeenCalledWith("save_settings", { settings: saved });
  });
});
