// Local UI preferences stored in localStorage: startup scan, background checks, scheduled
// auto-clean, excluded folders and the large-file threshold.

export const AUTO_SCAN_STORAGE_KEY = "rinse.autoScan";
export const AUTO_APP_UPDATES_STORAGE_KEY = "rinse.autoAppUpdates";
export const BACKGROUND_CHECKS_STORAGE_KEY = "rinse.backgroundChecks";
export const BACKGROUND_INTERVAL_STORAGE_KEY = "rinse.backgroundIntervalHours";
export const START_MINIMIZED_STORAGE_KEY = "rinse.startMinimized";
export const AUTO_CLEAN_STORAGE_KEY = "rinse.autoClean";
export const AUTO_CLEAN_CATEGORIES_STORAGE_KEY = "rinse.autoCleanCategories";
export const EXCLUSIONS_STORAGE_KEY = "rinse.exclusions";
export const LARGE_THRESHOLD_STORAGE_KEY = "rinse.largeFileThresholdMb";

export const BACKGROUND_INTERVAL_OPTIONS = [1, 3, 6, 12, 24] as const;
export const DEFAULT_BACKGROUND_INTERVAL_HOURS = 3;

export const LARGE_THRESHOLD_OPTIONS = [50, 100, 500, 1000] as const;
export const DEFAULT_LARGE_THRESHOLD_MB = 100;

/** User-level categories the scheduled auto-clean may clean (registry order). */
export const AUTO_CLEAN_CATEGORY_IDS = [
  "user_temp",
  "recycle_bin",
  "browser_cache",
  "app_cache",
  "error_reports",
  "crash_dumps",
  "gpu_cache",
  "inet_cache",
] as const;

/** Default auto-clean set: every allowed category except the Recycle Bin. */
export const DEFAULT_AUTO_CLEAN_CATEGORY_IDS: string[] = AUTO_CLEAN_CATEGORY_IDS.filter(
  (id) => id !== "recycle_bin",
);

function readFlag(key: string, defaultOn: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) {
      return defaultOn;
    }
    return raw === "on";
  } catch {
    return defaultOn;
  }
}

function writeFlag(key: string, enabled: boolean): void {
  try {
    localStorage.setItem(key, enabled ? "on" : "off");
  } catch {
    // Ignore storage errors: the setting still applies for this session.
  }
}

/** Startup checks are enabled unless the user explicitly turned them off. */
export function normalizeAutoScan(value: string | null | undefined): boolean {
  return value !== "off";
}

export function readAutoScanSetting(): boolean {
  return readFlag(AUTO_SCAN_STORAGE_KEY, true);
}

export function writeAutoScanSetting(enabled: boolean): void {
  writeFlag(AUTO_SCAN_STORAGE_KEY, enabled);
}

/** Automatic checks for Rinse updates are enabled unless explicitly turned off. */
export function readAutoAppUpdatesSetting(): boolean {
  return readFlag(AUTO_APP_UPDATES_STORAGE_KEY, true);
}

export function writeAutoAppUpdatesSetting(enabled: boolean): void {
  writeFlag(AUTO_APP_UPDATES_STORAGE_KEY, enabled);
}

/** Background checks are enabled unless the user explicitly turned them off. */
export function readBackgroundChecksSetting(): boolean {
  return readFlag(BACKGROUND_CHECKS_STORAGE_KEY, true);
}

export function writeBackgroundChecksSetting(enabled: boolean): void {
  writeFlag(BACKGROUND_CHECKS_STORAGE_KEY, enabled);
}

/** Accepts only the supported hour values; anything else falls back to 3 hours. */
export function normalizeBackgroundInterval(value: string | number | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(value ?? "", 10);
  return (BACKGROUND_INTERVAL_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_BACKGROUND_INTERVAL_HOURS;
}

export function readBackgroundIntervalHours(): number {
  try {
    return normalizeBackgroundInterval(localStorage.getItem(BACKGROUND_INTERVAL_STORAGE_KEY));
  } catch {
    return DEFAULT_BACKGROUND_INTERVAL_HOURS;
  }
}

export function writeBackgroundIntervalHours(hours: number): void {
  try {
    localStorage.setItem(
      BACKGROUND_INTERVAL_STORAGE_KEY,
      String(normalizeBackgroundInterval(hours)),
    );
  } catch {
    // Ignore storage errors.
  }
}

/** Starting minimized to the tray is enabled unless explicitly turned off. */
export function readStartMinimizedSetting(): boolean {
  return readFlag(START_MINIMIZED_STORAGE_KEY, true);
}

export function writeStartMinimizedSetting(enabled: boolean): void {
  writeFlag(START_MINIMIZED_STORAGE_KEY, enabled);
}

/** Scheduled auto-clean is off unless the user explicitly turned it on. */
export function readAutoCleanSetting(): boolean {
  return readFlag(AUTO_CLEAN_STORAGE_KEY, false);
}

export function writeAutoCleanSetting(enabled: boolean): void {
  writeFlag(AUTO_CLEAN_STORAGE_KEY, enabled);
}

/**
 * Parses the stored auto-clean category list: unknown ids are dropped, stored order does not
 * matter, and a missing or corrupt value falls back to the default set.
 */
export function parseAutoCleanCategories(raw: string | null | undefined): string[] {
  if (raw == null) {
    return [...DEFAULT_AUTO_CLEAN_CATEGORY_IDS];
  }
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) {
      return [...DEFAULT_AUTO_CLEAN_CATEGORY_IDS];
    }
    const selected = new Set(data.filter((item): item is string => typeof item === "string"));
    return AUTO_CLEAN_CATEGORY_IDS.filter((id) => selected.has(id));
  } catch {
    return [...DEFAULT_AUTO_CLEAN_CATEGORY_IDS];
  }
}

export function readAutoCleanCategories(): string[] {
  try {
    return parseAutoCleanCategories(localStorage.getItem(AUTO_CLEAN_CATEGORIES_STORAGE_KEY));
  } catch {
    return [...DEFAULT_AUTO_CLEAN_CATEGORY_IDS];
  }
}

export function writeAutoCleanCategories(ids: string[]): void {
  try {
    localStorage.setItem(AUTO_CLEAN_CATEGORIES_STORAGE_KEY, JSON.stringify(resolveAutoCleanIds(ids)));
  } catch {
    // Ignore storage errors.
  }
}

/** Keeps only ids that auto-clean is allowed to touch, in registry order. */
export function resolveAutoCleanIds(selected: string[]): string[] {
  const set = new Set(selected);
  return AUTO_CLEAN_CATEGORY_IDS.filter((id) => set.has(id));
}

/**
 * Normalizes an absolute local folder path for exclusions, mirroring the Rust side:
 * `C:/Temp/Keep/` → `c:\temp\keep`, a drive root → `c:`. Returns null for invalid input.
 */
export function normalizeExclusionPath(raw: string): string | null {
  const trimmed = raw.trim().replace(/^"+|"+$/g, "").trim();
  if (!trimmed || /[*?"]/.test(trimmed)) {
    return null;
  }
  const replaced = trimmed.replace(/\//g, "\\");
  if (!/^[A-Za-z]:\\/.test(replaced)) {
    return null;
  }
  const drive = replaced.slice(0, 2).toLowerCase();
  const parts: string[] = [];
  for (const part of replaced.slice(3).split("\\")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part.toLowerCase());
  }
  return parts.length === 0 ? drive : `${drive}\\${parts.join("\\")}`;
}

export type ExclusionCheck =
  | { ok: true; path: string }
  | { ok: false; reason: "invalid" | "root" | "duplicate" };

/** Validates a new exclusion entered by the user. */
export function checkExclusionInput(raw: string, existing: string[]): ExclusionCheck {
  const normalized = normalizeExclusionPath(raw);
  if (!normalized) {
    return { ok: false, reason: "invalid" };
  }
  if (normalized.length <= 2) {
    return { ok: false, reason: "root" };
  }
  if (existing.includes(normalized)) {
    return { ok: false, reason: "duplicate" };
  }
  return { ok: true, path: normalized };
}

/** Parses the stored exclusion list defensively; invalid entries are dropped. */
export function parseExclusions(raw: string | null | undefined): string[] {
  if (!raw) {
    return [];
  }
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) {
      return [];
    }
    const result: string[] = [];
    for (const item of data) {
      if (typeof item !== "string") {
        continue;
      }
      const normalized = normalizeExclusionPath(item);
      if (normalized && normalized.length > 2 && !result.includes(normalized)) {
        result.push(normalized);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function readExclusions(): string[] {
  try {
    return parseExclusions(localStorage.getItem(EXCLUSIONS_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function writeExclusions(list: string[]): void {
  try {
    localStorage.setItem(EXCLUSIONS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage errors.
  }
}

/** Accepts only the supported threshold values; anything else falls back to 100 MB. */
export function normalizeLargeThreshold(value: string | number | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(value ?? "", 10);
  return (LARGE_THRESHOLD_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_LARGE_THRESHOLD_MB;
}

export function readLargeThresholdMb(): number {
  try {
    return normalizeLargeThreshold(localStorage.getItem(LARGE_THRESHOLD_STORAGE_KEY));
  } catch {
    return DEFAULT_LARGE_THRESHOLD_MB;
  }
}

export function writeLargeThresholdMb(mb: number): void {
  try {
    localStorage.setItem(LARGE_THRESHOLD_STORAGE_KEY, String(normalizeLargeThreshold(mb)));
  } catch {
    // Ignore storage errors.
  }
}
