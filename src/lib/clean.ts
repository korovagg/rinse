// Pure helpers for the Clean tab: selection rules and applying clean results to scan rows.

import type { CategoryScan, CleanSummary } from "./ipc";

/** A category can be selected only when it has something to clean and no scan error. */
export function isSelectable(scan: CategoryScan): boolean {
  return scan.bytes > 0 && !scan.error;
}

export function defaultSelectedIds(scans: CategoryScan[]): string[] {
  return scans.filter((scan) => scan.defaultChecked && isSelectable(scan)).map((scan) => scan.id);
}

/** Total bytes of the currently selected categories. */
export function selectedBytes(scans: CategoryScan[], selected: Set<string>): number {
  return scans
    .filter((scan) => selected.has(scan.id) && isSelectable(scan))
    .reduce((sum, scan) => sum + scan.bytes, 0);
}

/**
 * Selection after a manual user-level scan: user-level categories fall back to their safe
 * defaults; system-level selections that are still selectable are kept.
 */
export function nextSelectionAfterUserScan(
  previous: Set<string>,
  userScans: CategoryScan[],
  systemScans: CategoryScan[] | null,
): Set<string> {
  const next = new Set<string>(defaultSelectedIds(userScans));
  if (systemScans) {
    for (const id of previous) {
      const systemScan = systemScans.find((scan) => scan.id === id);
      if (systemScan && isSelectable(systemScan)) {
        next.add(id);
      }
    }
  }
  return next;
}

/**
 * Selection after measuring system/advanced categories: system-level categories fall back to
 * their safe defaults; user-level selections are kept as they are (when still selectable).
 */
export function nextSelectionAfterSystemScan(
  previous: Set<string>,
  userScans: CategoryScan[] | null,
  systemScans: CategoryScan[],
): Set<string> {
  const next = new Set<string>();
  if (userScans) {
    for (const id of previous) {
      const userScan = userScans.find((scan) => scan.id === id);
      if (userScan && isSelectable(userScan)) {
        next.add(id);
      }
    }
  }
  for (const id of defaultSelectedIds(systemScans)) {
    next.add(id);
  }
  return next;
}

/** Rows cleaned successfully drop to zero so the table matches the disk after a clean. */
export function applyCleanResults(
  scans: CategoryScan[] | null,
  summary: CleanSummary,
): CategoryScan[] | null {
  if (!scans) {
    return scans;
  }
  const cleaned = new Set(
    summary.results
      .filter((result) => result.status === "done" || result.status === "partial")
      .map((result) => result.id),
  );
  return scans.map((scan) =>
    cleaned.has(scan.id) ? { ...scan, bytes: 0, files: 0 } : scan,
  );
}

/**
 * Ids of scanned user-level categories that scheduled auto-clean should clean right now: only
 * categories in `allowedIds` (the user's auto-clean selection, already limited to user-level
 * categories by `resolveAutoCleanIds`) that contain something and scanned without errors.
 */
export function autoCleanIdsFor(scans: CategoryScan[], allowedIds: string[]): string[] {
  const allowed = new Set(allowedIds);
  return scans.filter((scan) => allowed.has(scan.id) && isSelectable(scan)).map((scan) => scan.id);
}

/** Ids that were cleaned completely or partly and therefore leave the selection. */
export function cleanedIds(summary: CleanSummary): string[] {
  return summary.results
    .filter((result) => result.status === "done" || result.status === "partial")
    .map((result) => result.id);
}
