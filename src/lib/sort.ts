// Sorting helpers shared by the Largest files and Startup tables.

export type SortDirection = "asc" | "desc";

export interface SortState<K extends string> {
  key: K;
  direction: SortDirection;
}

/**
 * Cycles a column: clicking the active column flips the direction; clicking another column
 * starts with `initialDirection` (for example largest first for a size column).
 */
export function nextSort<K extends string>(
  current: SortState<K> | null,
  key: K,
  initialDirection: SortDirection = "asc",
): SortState<K> {
  if (current?.key === key) {
    return { key, direction: current.direction === "asc" ? "desc" : "asc" };
  }
  return { key, direction: initialDirection };
}

/** Natural, case-insensitive text comparison: "file 2" sorts before "file 10". */
export function compareText(left: string | null | undefined, right: string | null | undefined): number {
  return (left ?? "").localeCompare(right ?? "", undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

/** Applies a sort direction to a three-way comparison result. */
export function applyDirection(result: number, direction: SortDirection): number {
  return direction === "asc" || result === 0 ? result : -result;
}
