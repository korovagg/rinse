import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { asAppError } from "../lib/errors";
import { formatCount } from "../lib/format";
import {
  isMachineStartupSource,
  listStartup,
  setStartupEnabled,
  type AppError,
  type StartupEntry,
} from "../lib/ipc";
import { matchesQuery } from "../lib/search";
import { applyDirection, compareText, nextSort, type SortState } from "../lib/sort";
import { DismissButton } from "./DismissButton";
import { ErrorText } from "./ErrorText";
import { SortHeader } from "./SortHeader";
import { Switch } from "./Switch";

export interface StartupHandle {
  /** Re-reads the startup entries (used by the header's primary button). */
  refresh: () => void;
}

interface StartupTabProps {
  /** True while a Clean tab scan or clean job runs. */
  busy: boolean;
  /** Reports listing/toggling activity so background jobs stay out of the way. */
  onBusyChange: (busy: boolean) => void;
  /** Log and diagnostics links rendered in the bottom action bar. */
  links?: ReactNode;
}

function entryKey(entry: StartupEntry): string {
  return `${entry.source}::${entry.name}`;
}

type StartupSortKey = "name" | "location" | "state";

/**
 * Startup entries from the registry Run keys and both Startup folders. Switches write the same
 * StartupApproved value Task Manager writes; entries are never deleted. Machine-wide entries ask
 * for administrator approval through the helper.
 */
export const StartupTab = forwardRef<StartupHandle, StartupTabProps>(function StartupTab(
  { busy, onBusyChange, links },
  ref,
) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";

  const [entries, setEntries] = useState<StartupEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [error, setError] = useState<AppError | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortState<StartupSortKey> | null>(null);

  const onSort = useCallback((key: StartupSortKey) => {
    setSort((current) => nextSort(current, key, "asc"));
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setEntries(await listStartup());
    } catch (caught) {
      setError(asAppError(caught));
      setEntries((previous) => previous ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useImperativeHandle(ref, () => ({ refresh: () => void refresh() }), [refresh]);

  const busyNow = loading || toggling.size > 0;
  useEffect(() => {
    onBusyChange(busyNow);
  }, [busyNow, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);

  const toggle = useCallback(async (entry: StartupEntry, enabled: boolean) => {
    const key = entryKey(entry);
    setError(null);
    setToggling((previous) => new Set(previous).add(key));
    try {
      await setStartupEnabled(entry.source, entry.name, enabled);
      setEntries((previous) =>
        previous
          ? previous.map((item) =>
              item.source === entry.source && item.name === entry.name ? { ...item, enabled } : item,
            )
          : previous,
      );
    } catch (caught) {
      setError(asAppError(caught));
    } finally {
      setToggling((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    }
  }, []);

  const filtered = useMemo(() => {
    if (!entries) {
      return [];
    }
    if (!query.trim()) {
      return entries;
    }
    return entries.filter((entry) =>
      matchesQuery([entry.name, entry.command, entry.executable, entry.source], query),
    );
  }, [entries, query]);

  // Without an explicit sort the backend order is kept (grouped by location, alphabetical).
  const rows = useMemo(() => {
    if (!sort) {
      return filtered;
    }
    const items = [...filtered];
    items.sort((left, right) => {
      let result = 0;
      if (sort.key === "name") {
        result = compareText(left.name, right.name);
      } else if (sort.key === "location") {
        result = compareText(
          t(`startup.source.${left.source}`),
          t(`startup.source.${right.source}`),
        );
      } else {
        // Enabled entries first in ascending order.
        result = Number(right.enabled) - Number(left.enabled);
      }
      if (result === 0) {
        result = compareText(left.name, right.name);
      }
      return applyDirection(result, sort.direction);
    });
    return items;
  }, [filtered, sort, t]);

  return (
    <div className="tabpanel-pane">
      <div className="tabpanel-scroll">
        {error ? (
          <div className="banner banner-bad" role="alert">
            <div className="banner-text">
              <ErrorText error={error} showDetail />
            </div>
            <DismissButton onClick={() => setError(null)} />
          </div>
        ) : null}

        {entries === null ? (
          <div className="state-card">
            <div className="spinner" aria-hidden="true" />
            <div className="state-title">{t("startup.loading")}</div>
          </div>
        ) : entries.length === 0 ? (
          <div className="state-card">
            <div className="state-icon state-icon-good" aria-hidden="true">
              ✓
            </div>
            <div className="state-title">{t("startup.emptyTitle")}</div>
            <p className="state-hint">{t("startup.emptyHint")}</p>
          </div>
        ) : (
          <>
            <div className="large-toolbar">
              <p className="setting-text startup-hint">{t("startup.hint")}</p>
              <div className="search large-search" role="search">
                <svg
                  className="search-icon"
                  viewBox="0 0 24 24"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  type="search"
                  className="search-input"
                  placeholder={t("startup.searchPlaceholder")}
                  aria-label={t("startup.searchPlaceholder")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {!query ? (
                  <kbd className="search-kbd" aria-hidden="true">
                    Ctrl+F
                  </kbd>
                ) : null}
                {query ? (
                  <button
                    type="button"
                    className="search-clear"
                    aria-label={t("search.clear")}
                    title={t("search.clear")}
                    onClick={() => setQuery("")}
                  >
                    ✕
                  </button>
                ) : null}
              </div>
            </div>
            {filtered.length === 0 ? (
              <div className="state-card">
                <div className="state-title">{t("startup.noMatches")}</div>
                <p className="state-hint">{t("startup.noMatchesHint")}</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuery("")}>
                  {t("search.clear")}
                </button>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="items-table startup-table">
                  <thead>
                    <tr>
                      <SortHeader
                        column="name"
                        label={t("startup.table.name")}
                        className="col-name"
                        sort={sort}
                        onSort={onSort}
                      />
                      <SortHeader
                        column="location"
                        label={t("startup.table.location")}
                        className="col-location"
                        sort={sort}
                        onSort={onSort}
                      />
                      <SortHeader
                        column="state"
                        label={t("startup.table.state")}
                        className="col-switch"
                        sort={sort}
                        onSort={onSort}
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((entry) => {
                      const key = entryKey(entry);
                      const machine = isMachineStartupSource(entry.source);
                      const working = toggling.has(key);
                      return (
                        <tr key={key} className={entry.enabled ? "row" : "row row-disabled"}>
                          <td>
                            <div className="item-name">{entry.name}</div>
                            <div className="item-meta">
                              <span className="startup-command" title={entry.command}>
                                {entry.command}
                              </span>
                            </div>
                          </td>
                          <td className="col-location">
                            <span className={machine ? "badge badge-machine" : "badge"} title={t("startup.sourceTitle")}>
                              {t(`startup.source.${entry.source}`)}
                            </span>
                          </td>
                          <td className="col-switch">
                            <div className="switch-cell">
                              <Switch
                                checked={entry.enabled}
                                disabled={busy || working}
                                label={t("startup.toggleLabel", { name: entry.name })}
                                onChange={(next) => void toggle(entry, next)}
                              />
                              <span className="switch-state">
                                {working
                                  ? t("startup.working")
                                  : entry.enabled
                                    ? t("startup.stateOn")
                                    : t("startup.stateOff")}
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      <div className="actionbar">
        <div className="actionbar-left">
          <div className="actionbar-info">
            {entries !== null ? (
              <span>{t("startup.countLabel", { count: formatCount(entries.length, locale) })}</span>
            ) : null}
          </div>
          {links ? <div className="actionbar-links">{links}</div> : null}
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void refresh()}
          disabled={busy || loading || toggling.size > 0}
        >
          {t("actions.refresh")}
        </button>
      </div>
    </div>
  );
});
