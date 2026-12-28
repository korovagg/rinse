import { useTranslation } from "react-i18next";

import type { SortState } from "../lib/sort";

interface SortHeaderProps<K extends string> {
  column: K;
  label: string;
  className?: string;
  sort: SortState<K> | null;
  onSort: (key: K) => void;
}

/** Clickable column header with an ascending/descending indicator. */
export function SortHeader<K extends string>({
  column,
  label,
  className,
  sort,
  onSort,
}: SortHeaderProps<K>) {
  const { t } = useTranslation();
  const active = sort?.key === column;
  const ariaSort = active ? (sort?.direction === "asc" ? "ascending" : "descending") : "none";
  return (
    <th scope="col" className={className} aria-sort={ariaSort}>
      <button
        type="button"
        className={active ? "th-sort th-sort-active" : "th-sort"}
        aria-label={t("table.sortBy", { column: label })}
        onClick={() => onSort(column)}
      >
        {label}
        <span className="th-sort-mark" aria-hidden="true">
          {active ? (sort?.direction === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );
}
