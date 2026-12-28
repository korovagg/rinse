/**
 * Case-insensitive substring search across several fields (name, versions, category, source).
 * An empty or whitespace-only query matches everything. `null`/`undefined` fields never match.
 */
export function matchesQuery(fields: Array<string | null | undefined>, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return fields.some((field) => typeof field === "string" && field.toLowerCase().includes(needle));
}
