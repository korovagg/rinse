// Persisted settings live in Rust (`settings.json` next to the app data). The frontend loads
// them once on startup and saves every change through the `get_settings` / `save_settings`
// commands. Old versions kept values in localStorage; `loadSettings` migrates them once.

import { invoke } from "@tauri-apps/api/core";

import { normalizeLanguageSetting, type LanguageSetting } from "../i18n";
import { normalizeThemeSetting, type ThemeSetting } from "../theme";
import {
  AUTO_CLEAN_CATEGORY_IDS,
  BACKGROUND_INTERVAL_OPTIONS,
  DEFAULT_AUTO_CLEAN_CATEGORY_IDS,
  DEFAULT_BACKGROUND_INTERVAL_HOURS,
  DEFAULT_LARGE_THRESHOLD_MB,
  LARGE_THRESHOLD_OPTIONS,
  normalizeBackgroundInterval,
  normalizeLargeThreshold,
  parseAutoCleanCategoriesValue,
  parseExclusionsValue,
  resolveAutoCleanIds,
} from "./preferences";

export interface Settings {
  language: LanguageSetting;
  theme: ThemeSetting;
  autoScan: boolean;
  autoAppUpdates: boolean;
  backgroundChecks: boolean;
  backgroundIntervalHours: number;
  startMinimized: boolean;
  autoClean: boolean;
  autoCleanCategories: string[];
  exclusions: string[];
  largeFileThresholdMb: number;
}

export const DEFAULT_SETTINGS: Settings = {
  language: "auto",
  theme: "system",
  autoScan: true,
  autoAppUpdates: true,
  backgroundChecks: true,
  backgroundIntervalHours: DEFAULT_BACKGROUND_INTERVAL_HOURS,
  startMinimized: true,
  autoClean: false,
  autoCleanCategories: [...DEFAULT_AUTO_CLEAN_CATEGORY_IDS],
  exclusions: [],
  largeFileThresholdMb: DEFAULT_LARGE_THRESHOLD_MB,
};

const MIGRATION_KEY = "rinse.settingsMigrated";
const LEGACY_KEYS = [
  "rinse.lang",
  "rinse.theme",
  "rinse.autoScan",
  "rinse.autoAppUpdates",
  "rinse.backgroundChecks",
  "rinse.backgroundIntervalHours",
  "rinse.startMinimized",
  "rinse.autoClean",
  "rinse.autoCleanCategories",
  "rinse.exclusions",
  "rinse.largeFileThresholdMb",
];

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Validates and fills every setting, tolerating partial or corrupted input. */
export function normalizeSettings(raw: unknown): Settings {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const interval = Number(input.backgroundIntervalHours);
  const threshold = Number(input.largeFileThresholdMb);
  return {
    language: normalizeLanguageSetting(
      typeof input.language === "string" ? input.language : undefined,
    ),
    theme: normalizeThemeSetting(typeof input.theme === "string" ? input.theme : undefined),
    autoScan: booleanOr(input.autoScan, DEFAULT_SETTINGS.autoScan),
    autoAppUpdates: booleanOr(input.autoAppUpdates, DEFAULT_SETTINGS.autoAppUpdates),
    backgroundChecks: booleanOr(input.backgroundChecks, DEFAULT_SETTINGS.backgroundChecks),
    backgroundIntervalHours: (BACKGROUND_INTERVAL_OPTIONS as readonly number[]).includes(interval)
      ? interval
      : DEFAULT_BACKGROUND_INTERVAL_HOURS,
    startMinimized: booleanOr(input.startMinimized, DEFAULT_SETTINGS.startMinimized),
    autoClean: booleanOr(input.autoClean, DEFAULT_SETTINGS.autoClean),
    autoCleanCategories: Array.isArray(input.autoCleanCategories)
      ? resolveAutoCleanIds(
          input.autoCleanCategories.filter((item): item is string => typeof item === "string"),
        )
      : parseAutoCleanCategoriesValue(undefined),
    exclusions: Array.isArray(input.exclusions) ? parseExclusionsValue(input.exclusions) : [],
    largeFileThresholdMb: (LARGE_THRESHOLD_OPTIONS as readonly number[]).includes(threshold)
      ? threshold
      : DEFAULT_LARGE_THRESHOLD_MB,
  };
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

/** Applies legacy localStorage values (0.2.x and earlier) on top of base settings. */
export function applyLegacySettings(base: Settings): { settings: Settings; hadLegacy: boolean } {
  let hadLegacy = false;
  const next: Settings = {
    ...base,
    autoCleanCategories: [...base.autoCleanCategories],
    exclusions: [...base.exclusions],
  };

  const language = storageGet("rinse.lang");
  if (language !== null) {
    next.language = normalizeLanguageSetting(language);
    hadLegacy = true;
  }
  const theme = storageGet("rinse.theme");
  if (theme !== null) {
    next.theme = normalizeThemeSetting(theme);
    hadLegacy = true;
  }
  const legacyBool = (key: string, apply: (value: boolean) => void) => {
    const raw = storageGet(key);
    if (raw !== null) {
      apply(raw === "on");
      hadLegacy = true;
    }
  };
  legacyBool("rinse.autoScan", (value) => (next.autoScan = value));
  legacyBool("rinse.autoAppUpdates", (value) => (next.autoAppUpdates = value));
  legacyBool("rinse.backgroundChecks", (value) => (next.backgroundChecks = value));
  legacyBool("rinse.startMinimized", (value) => (next.startMinimized = value));
  legacyBool("rinse.autoClean", (value) => (next.autoClean = value));

  const interval = storageGet("rinse.backgroundIntervalHours");
  if (interval !== null) {
    next.backgroundIntervalHours = normalizeBackgroundInterval(interval);
    hadLegacy = true;
  }
  const categories = storageGet("rinse.autoCleanCategories");
  if (categories !== null) {
    try {
      next.autoCleanCategories = parseAutoCleanCategoriesValue(JSON.parse(categories));
    } catch {
      next.autoCleanCategories = [...DEFAULT_AUTO_CLEAN_CATEGORY_IDS];
    }
    hadLegacy = true;
  }
  const exclusions = storageGet("rinse.exclusions");
  if (exclusions !== null) {
    try {
      next.exclusions = parseExclusionsValue(JSON.parse(exclusions));
    } catch {
      next.exclusions = [];
    }
    hadLegacy = true;
  }
  const threshold = storageGet("rinse.largeFileThresholdMb");
  if (threshold !== null) {
    next.largeFileThresholdMb = normalizeLargeThreshold(threshold);
    hadLegacy = true;
  }
  return { settings: normalizeSettings(next), hadLegacy };
}

/**
 * Loads settings from Rust and performs the one-time migration of legacy localStorage values.
 * Falls back to defaults when IPC is unavailable (browser tests/preview).
 */
export async function loadSettings(): Promise<Settings> {
  let base = normalizeSettings(DEFAULT_SETTINGS);
  let fromRust = false;
  try {
    base = normalizeSettings(await invoke<unknown>("get_settings"));
    fromRust = true;
  } catch {
    // IPC unavailable (browser preview/tests): use defaults and legacy values.
  }
  const migrated = storageGet(MIGRATION_KEY) === "1";
  if (!migrated) {
    const { settings: merged, hadLegacy } = applyLegacySettings(base);
    base = merged;
    if (hadLegacy && fromRust) {
      try {
        base = normalizeSettings(await invoke<unknown>("save_settings", { settings: base }));
      } catch {
        // Keep the merged settings in memory even if saving failed.
      }
    }
    try {
      localStorage.setItem(MIGRATION_KEY, "1");
    } catch {
      // Ignore storage errors.
    }
    for (const key of LEGACY_KEYS) {
      storageRemove(key);
    }
  }
  return base;
}

const SETTINGS_KEYS = [
  "language",
  "theme",
  "autoScan",
  "autoAppUpdates",
  "backgroundChecks",
  "backgroundIntervalHours",
  "startMinimized",
  "autoClean",
  "autoCleanCategories",
  "exclusions",
  "largeFileThresholdMb",
] as const;

/** Parses pasted settings JSON; returns null when it is not a Rinse settings object. */
export function parseSettingsImport(text: string): unknown | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const hasKnownKey = SETTINGS_KEYS.some((key) => key in record);
  if (!hasKnownKey) {
    return null;
  }
  if ("autoCleanCategories" in record && !Array.isArray(record.autoCleanCategories)) {
    return null;
  }
  if ("exclusions" in record && !Array.isArray(record.exclusions)) {
    return null;
  }
  for (const key of [
    "autoScan",
    "autoAppUpdates",
    "backgroundChecks",
    "startMinimized",
    "autoClean",
  ] as const) {
    if (key in record && typeof record[key] !== "boolean") {
      return null;
    }
  }
  if ("backgroundIntervalHours" in record && typeof record.backgroundIntervalHours !== "number") {
    return null;
  }
  if ("largeFileThresholdMb" in record && typeof record.largeFileThresholdMb !== "number") {
    return null;
  }
  if ("language" in record && typeof record.language !== "string") {
    return null;
  }
  if ("theme" in record && typeof record.theme !== "string") {
    return null;
  }
  return parsed;
}

/** Persists settings through Rust (which normalizes and applies them to tray/background). */
export async function saveSettings(settings: Settings): Promise<Settings> {
  const normalized = normalizeSettings(settings);
  return normalizeSettings(await invoke<unknown>("save_settings", { settings: normalized }));
}

export { AUTO_CLEAN_CATEGORY_IDS };
