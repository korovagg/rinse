// Pure preference constants and normalizers shared by the settings store and the UI. The values
// themselves live in `settings.json` (Rust-owned); see `src/lib/settings.ts`.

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

/** Accepts only the supported hour values; anything else falls back to 3 hours. */
export function normalizeBackgroundInterval(value: string | number | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(value ?? "", 10);
  return (BACKGROUND_INTERVAL_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_BACKGROUND_INTERVAL_HOURS;
}

/** Accepts only the supported threshold values; anything else falls back to 100 MB. */
export function normalizeLargeThreshold(value: string | number | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(value ?? "", 10);
  return (LARGE_THRESHOLD_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_LARGE_THRESHOLD_MB;
}

/** Keeps only ids that auto-clean is allowed to touch, in registry order. */
export function resolveAutoCleanIds(selected: string[]): string[] {
  const set = new Set(selected);
  return AUTO_CLEAN_CATEGORY_IDS.filter((id) => set.has(id));
}

/** Parses a raw auto-clean category array defensively; invalid input restores the defaults. */
export function parseAutoCleanCategoriesValue(data: unknown): string[] {
  if (!Array.isArray(data)) {
    return [...DEFAULT_AUTO_CLEAN_CATEGORY_IDS];
  }
  const selected = new Set(data.filter((item): item is string => typeof item === "string"));
  return AUTO_CLEAN_CATEGORY_IDS.filter((id) => selected.has(id));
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

/** Parses a raw exclusion array defensively; invalid entries are dropped and duplicates merged. */
export function parseExclusionsValue(data: unknown): string[] {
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
}
