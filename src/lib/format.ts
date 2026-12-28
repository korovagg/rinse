// Locale-aware formatting helpers used by the UI.

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Formats a byte count using the locale's number format: `1536` → `1.5 KB` (en) / `1,5 KB` (ru). */
export function formatBytes(bytes: number | null | undefined, locale: string): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : 2;
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  return `${formatted} ${BYTE_UNITS[unit]}`;
}

/** Formats an integer count with the locale's digit grouping. */
export function formatCount(value: number, locale: string): string {
  if (!Number.isFinite(value)) {
    return "0";
  }
  return new Intl.NumberFormat(locale).format(value);
}

/** Formats an RFC 3339 timestamp in the user's locale; keeps the value when it cannot be parsed. */
export function formatTimestamp(timestamp: string, locale: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return timestamp;
  }
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }).format(date);
  } catch {
    return timestamp;
  }
}

/** Formats a size threshold in megabytes: 50 → `50 MB`, 1000 → `1 GB`. */
export function formatThreshold(mb: number): string {
  if (mb >= 1000 && mb % 1000 === 0) {
    return `${mb / 1000} GB`;
  }
  return `${mb} MB`;
}

/** Percent of `part` in `total` (0–100), or 0 when the total is unknown. */
export function percentOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((part / total) * 100)));
}
