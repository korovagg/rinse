import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { asAppError } from "../lib/errors";
import {
  formatBytes,
  formatCount,
  formatThreshold,
  formatTimestamp,
} from "../lib/format";
import {
  EVENTS,
  cancelLargeScan,
  deleteLargeFiles,
  onEvent,
  revealPath,
  scanLargeFiles,
  type AppError,
  type LargeDeleteSummary,
  type LargeFile,
  type LargeScanProgress,
  type LargeScanResult,
} from "../lib/ipc";
import { LARGE_THRESHOLD_OPTIONS } from "../lib/preferences";
import { matchesQuery } from "../lib/search";
import { applyDirection, compareText, nextSort, type SortState } from "../lib/sort";
import { usePresence } from "../lib/usePresence";
import { DismissButton } from "./DismissButton";
import { ErrorText } from "./ErrorText";
import { Modal } from "./Modal";
import { SelectAllCheckbox } from "./SelectAllCheckbox";
import { SortHeader } from "./SortHeader";
import { Toasts, type ToastMessage, type ToastTone } from "./Toasts";

export interface LargeFilesHandle {
  /** Starts a new scan (used by the header's primary button). */
  startScan: () => void;
}

interface LargeFilesTabProps {
  thresholdMb: number;
  exclusions: string[];
  /** True while a Clean tab scan or clean job runs. */
  busy: boolean;
  onThresholdChange: (mb: number) => void;
  /** Reports whether this tab is scanning or moving files so background jobs stay out of the way. */
  onBusyChange: (busy: boolean, scanning: boolean) => void;
  /** Log and diagnostics links rendered in the bottom action bar. */
  links?: ReactNode;
  /** Optional app-level toast sink; when omitted the tab shows its own toast. */
  onToast?: (tone: ToastTone, lines: string[]) => void;
}

type Phase = "idle" | "scanning" | "results";
type LargeSortKey = "name" | "size" | "modified";

function splitPath(path: string): { name: string; dir: string } {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (index < 0) {
    return { name: path, dir: "" };
  }
  return { name: path.slice(index + 1), dir: path.slice(0, index) };
}

function FolderIcon() {
  return (
    <svg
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
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function LargeFilesSearchIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v3" />
      <path d="M3 7v10a2 2 0 0 0 2 2h7" />
      <circle cx="16.5" cy="16.5" r="3.5" />
      <path d="m19.1 19.1 2.2 2.2" />
    </svg>
  );
}

interface ConfirmDeleteDialogProps {
  open: boolean;
  files: LargeFile[];
  totalBytes: number;
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmDeleteDialog({ open, files, totalBytes, onConfirm, onCancel }: ConfirmDeleteDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const { mounted, closing } = usePresence(open && files.length > 0);

  if (!mounted || files.length === 0) {
    return null;
  }

  return (
    <Modal
      titleId="confirm-delete-title"
      title={t("large.deleteTitle")}
      onClose={onCancel}
      closing={closing}
      className="confirm-modal"
    >
      <p className="modal-hint">{t("large.deleteNote")}</p>
      <ul className="confirm-list">
        {files.map((file) => (
          <li key={file.path} className="confirm-row">
            <span className="confirm-name confirm-path" title={file.path}>
              {file.path}
            </span>
            <span className="confirm-size">{formatBytes(file.sizeBytes, locale)}</span>
          </li>
        ))}
      </ul>
      <div className="confirm-total">
        <span>{t("large.confirmTotal", { count: formatCount(files.length, locale) })}</span>
        <strong>{formatBytes(totalBytes, locale)}</strong>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          {t("actions.cancel")}
        </button>
        <button type="button" className="btn btn-primary" onClick={onConfirm}>
          {t("large.deleteConfirm")}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Largest-files tool: scans all fixed drives for files at or above the selected size and moves
 * the selected ones to the Recycle Bin.
 */
export const LargeFilesTab = forwardRef<LargeFilesHandle, LargeFilesTabProps>(function LargeFilesTab(
  { thresholdMb, exclusions, busy, onThresholdChange, onBusyChange, links, onToast },
  ref,
) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";

  const [phase, setPhase] = useState<Phase>("idle");
  const [result, setResult] = useState<LargeScanResult | null>(null);
  const [progress, setProgress] = useState<LargeScanProgress | null>(null);
  const [scanError, setScanError] = useState<AppError | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteSummary, setDeleteSummary] = useState<LargeDeleteSummary | null>(null);
  const [actionError, setActionError] = useState<AppError | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeqRef = useRef(0);
  const [sort, setSort] = useState<SortState<LargeSortKey> | null>({
    key: "size",
    direction: "desc",
  });

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const onSort = useCallback((key: LargeSortKey) => {
    setSort((current) => nextSort(current, key, key === "name" ? "asc" : "desc"));
  }, []);

  const scanning = phase === "scanning";

  useEffect(() => {
    onBusyChange(scanning || deleting, scanning);
  }, [scanning, deleting, onBusyChange]);

  useEffect(() => () => onBusyChange(false, false), [onBusyChange]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onEvent<LargeScanProgress>(EVENTS.largeScanProgress, (update) => setProgress(update)).then(
      (fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      },
    );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const startScan = useCallback(async () => {
    if (phase === "scanning" || deleting || busy) {
      return;
    }
    setScanError(null);
    setActionError(null);
    setDeleteSummary(null);
    setSelected(new Set());
    setQuery("");
    setProgress({ scannedFiles: 0, found: 0, currentDir: "" });
    setPhase("scanning");
    try {
      const scanned = await scanLargeFiles(thresholdMb, exclusions);
      setResult(scanned);
      setPhase("results");
    } catch (error) {
      const appError = asAppError(error);
      setPhase("idle");
      if (appError.code !== "large_scan_cancelled") {
        setScanError(appError);
      }
    }
  }, [phase, deleting, busy, thresholdMb, exclusions]);

  useImperativeHandle(ref, () => ({ startScan: () => void startScan() }), [startScan]);

  const cancelScan = useCallback(() => {
    void cancelLargeScan().catch(() => {});
  }, []);

  const files = useMemo(() => result?.files ?? [], [result]);

  const filtered = useMemo(() => {
    if (!query.trim()) {
      return files;
    }
    return files.filter((file) => matchesQuery([file.path], query));
  }, [files, query]);

  const selectedFiles = useMemo(
    () => files.filter((file) => selected.has(file.path)),
    [files, selected],
  );
  const selectedBytes = useMemo(
    () => selectedFiles.reduce((sum, file) => sum + file.sizeBytes, 0),
    [selectedFiles],
  );

  // Sorting applies to the filtered rows; files without a modification date stay last.
  const sortedFiles = useMemo(() => {
    if (!sort) {
      return filtered;
    }
    const items = [...filtered];
    items.sort((left, right) => {
      let result = 0;
      if (sort.key === "name") {
        result = compareText(splitPath(left.path).name, splitPath(right.path).name);
        if (result === 0) {
          result = compareText(left.path, right.path);
        }
      } else if (sort.key === "size") {
        result = left.sizeBytes - right.sizeBytes;
        if (result === 0) {
          result = compareText(left.path, right.path);
        }
      } else {
        const a = left.modified ?? "";
        const b = right.modified ?? "";
        if (!a && !b) {
          result = 0;
        } else if (!a) {
          return 1;
        } else if (!b) {
          return -1;
        } else {
          result = a < b ? -1 : a > b ? 1 : 0;
        }
      }
      return applyDirection(result, sort.direction);
    });
    return items;
  }, [filtered, sort]);

  const selectablePaths = useMemo(() => sortedFiles.map((file) => file.path), [sortedFiles]);
  const selectedVisible = selectablePaths.filter((path) => selected.has(path)).length;
  const allSelected = selectablePaths.length > 0 && selectedVisible === selectablePaths.length;

  const toggle = useCallback(
    (path: string) => {
      if (deleting || busy) {
        return;
      }
      setSelected((previous) => {
        const next = new Set(previous);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return next;
      });
    },
    [deleting, busy],
  );

  const toggleMany = useCallback(
    (paths: string[], checked: boolean) => {
      if (deleting || busy) {
        return;
      }
      setSelected((previous) => {
        const next = new Set(previous);
        for (const path of paths) {
          if (checked) {
            next.add(path);
          } else {
            next.delete(path);
          }
        }
        return next;
      });
    },
    [deleting, busy],
  );

  const confirmDelete = useCallback(async () => {
    if (deleting || selectedFiles.length === 0) {
      return;
    }
    setConfirmOpen(false);
    setDeleting(true);
    setActionError(null);
    setDeleteSummary(null);
    try {
      const summary = await deleteLargeFiles(
        selectedFiles.map((file) => file.path),
        exclusions,
      );
      if (summary.failed.length === 0) {
        // Successful moves are transient: show a floating toast instead of a permanent banner.
        setDeleteSummary(null);
        if (summary.moved.length > 0) {
          const line = t("large.movedBanner", {
            count: formatCount(summary.moved.length, locale),
            size: formatBytes(summary.movedBytes, locale),
          });
          if (onToast) {
            onToast("ok", [line]);
          } else {
            const id = ++toastSeqRef.current;
            setToasts((previous) => [...previous.slice(-2), { id, tone: "ok", lines: [line] }]);
          }
        }
      } else {
        setDeleteSummary(summary);
      }
      // The backend reports the verified canonical path, which can differ from the scanned path
      // in letter case: match moved files case-insensitively.
      const movedKeys = new Set(summary.moved.map((file) => file.path.toLowerCase()));
      setResult((previous) =>
        previous
          ? {
              ...previous,
              files: previous.files.filter((file) => !movedKeys.has(file.path.toLowerCase())),
              totalFound: Math.max(0, previous.totalFound - movedKeys.size),
              totalBytes: Math.max(0, previous.totalBytes - summary.movedBytes),
            }
          : previous,
      );
      setSelected((previous) => {
        const next = new Set(previous);
        for (const path of previous) {
          if (movedKeys.has(path.toLowerCase())) {
            next.delete(path);
          }
        }
        return next;
      });
    } catch (error) {
      setActionError(asAppError(error));
    } finally {
      setDeleting(false);
    }
  }, [deleting, selectedFiles, exclusions, locale, t, onToast]);

  const showInExplorer = useCallback((path: string) => {
    void revealPath(path).catch((error) => setActionError(asAppError(error)));
  }, []);

  const showToolbar = phase !== "scanning";

  return (
    <div className="tabpanel-pane">
      <div className="tabpanel-scroll">
        {scanError ? (
          <div className="banner banner-bad" role="alert">
            <div className="banner-text">
              <ErrorText error={scanError} showDetail />
            </div>
            <DismissButton onClick={() => setScanError(null)} />
          </div>
        ) : null}
        {actionError ? (
          <div className="banner banner-bad" role="alert">
            <div className="banner-text">
              <ErrorText error={actionError} showDetail />
            </div>
            <DismissButton onClick={() => setActionError(null)} />
          </div>
        ) : null}
        {deleteSummary ? (
          <div
            className={`banner ${deleteSummary.failed.length > 0 ? "banner-warn" : "banner-ok"}`}
            role="status"
          >
            <div className="banner-text">
              {deleteSummary.moved.length > 0 ? (
                <span>
                  {t("large.movedBanner", {
                    count: formatCount(deleteSummary.moved.length, locale),
                    size: formatBytes(deleteSummary.movedBytes, locale),
                  })}
                </span>
              ) : null}
              {deleteSummary.failed.length > 0 ? (
                <ul className="failure-list">
                  {deleteSummary.failed.map((failure) => (
                    <li key={failure.path}>
                      <span className="failure-path" title={failure.path}>
                        {failure.path}
                      </span>{" "}
                      <ErrorText error={failure.error} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <DismissButton onClick={() => setDeleteSummary(null)} />
          </div>
        ) : null}

        {phase === "idle" && !result ? (
          <div className="state-card">
            <div className="state-icon" aria-hidden="true">
              <LargeFilesSearchIcon />
            </div>
            <div className="state-title">{t("large.emptyTitle")}</div>
            <p className="state-hint">{t("large.emptyHint")}</p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void startScan()}
              disabled={busy || deleting}
            >
              {t("actions.findFiles")}
            </button>
          </div>
        ) : null}

        {phase === "scanning" ? (
          <div className="state-card">
            <div className="spinner" aria-hidden="true" />
            <div className="state-title">{t("large.scanningTitle")}</div>
            <p className="state-hint">
              {t("large.scanningStats", {
                scanned: formatCount(progress?.scannedFiles ?? 0, locale),
                found: formatCount(progress?.found ?? 0, locale),
              })}
            </p>
            <p className="state-hint large-current-dir" title={progress?.currentDir ?? ""}>
              {progress?.currentDir ?? ""}
            </p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={cancelScan}>
              {t("large.cancel")}
            </button>
          </div>
        ) : null}

        {phase === "results" && result ? (
          result.files.length === 0 ? (
            <div className="state-card">
              <div className="state-icon state-icon-good" aria-hidden="true">
                ✓
              </div>
              <div className="state-title">{t("large.notFoundTitle")}</div>
              <p className="state-hint">{t("large.notFoundHint", { size: formatThreshold(thresholdMb) })}</p>
            </div>
          ) : (
            <>
              <div className="large-toolbar">
                <div className="large-summary">
                  <span>
                    {t("large.resultsSummary", {
                      count: formatCount(result.totalFound, locale),
                      size: formatBytes(result.totalBytes, locale),
                    })}
                  </span>
                  {result.truncated ? (
                    <span className="muted">
                      {t("large.truncated", {
                        shown: formatCount(result.files.length, locale),
                        total: formatCount(result.totalFound, locale),
                      })}
                    </span>
                  ) : null}
                </div>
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
                    placeholder={t("large.searchPlaceholder")}
                    aria-label={t("large.searchPlaceholder")}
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
                  <div className="state-title">{t("large.noMatches")}</div>
                  <p className="state-hint">{t("large.noMatchesHint")}</p>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuery("")}>
                    {t("search.clear")}
                  </button>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="items-table large-table">
                    <thead>
                      <tr>
                        <th className="col-check">
                          <SelectAllCheckbox
                            checked={allSelected}
                            indeterminate={selectedVisible > 0 && !allSelected}
                            disabled={deleting || busy || filtered.length === 0}
                            label={t("large.selectAll")}
                            onChange={(checked) => toggleMany(selectablePaths, checked)}
                          />
                        </th>
                        <SortHeader
                          column="name"
                          label={t("large.table.file")}
                          className="col-name"
                          sort={sort}
                          onSort={onSort}
                        />
                        <SortHeader
                          column="size"
                          label={t("large.table.size")}
                          className="col-size cell-right th-sort-end"
                          sort={sort}
                          onSort={onSort}
                        />
                        <SortHeader
                          column="modified"
                          label={t("large.table.modified")}
                          className="col-modified"
                          sort={sort}
                          onSort={onSort}
                        />
                        <th className="col-reveal">
                          <span className="sr-only">{t("large.table.actions")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedFiles.map((file) => {
                        const parts = splitPath(file.path);
                        const checked = selected.has(file.path);
                        return (
                          <tr
                            key={file.path}
                            className={checked ? "row row-selectable row-selected" : "row row-selectable"}
                          >
                            <td className="col-check">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={deleting || busy}
                                aria-label={t("large.selectFile", { name: parts.name })}
                                onChange={() => toggle(file.path)}
                              />
                            </td>
                            <td>
                              <div className="item-name">{parts.name}</div>
                              <div className="item-meta">
                                <span className="large-dir" title={file.path}>
                                  {parts.dir}
                                </span>
                              </div>
                            </td>
                            <td className="col-size cell-right">
                              <span className="version">{formatBytes(file.sizeBytes, locale)}</span>
                            </td>
                            <td className="col-modified">
                              <span className="muted">
                                {file.modified ? formatTimestamp(file.modified, locale) : "—"}
                              </span>
                            </td>
                            <td className="col-reveal">
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm btn-icon"
                                onClick={() => showInExplorer(file.path)}
                                aria-label={t("large.showInExplorer")}
                                title={t("large.showInExplorer")}
                              >
                                <FolderIcon />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )
        ) : null}
      </div>

      {showToolbar ? (
        <div className="actionbar">
          <div className="actionbar-left">
            <div className="actionbar-info">
              <label className="inline-select" htmlFor="large-threshold">
                <span>{t("large.threshold")}</span>
                <select
                  id="large-threshold"
                  className="settings-select settings-select-sm"
                  value={thresholdMb}
                  disabled={scanning || deleting || busy}
                  onChange={(event) => onThresholdChange(Number(event.target.value))}
                >
                  {LARGE_THRESHOLD_OPTIONS.map((mb) => (
                    <option key={mb} value={mb}>
                      {formatThreshold(mb)}
                    </option>
                  ))}
                </select>
              </label>
              {phase === "results" && result && result.files.length > 0 ? (
                selected.size > 0 ? (
                  <span className="selected-count" key={selected.size}>
                    {t("large.selected", {
                      count: formatCount(selected.size, locale),
                      size: formatBytes(selectedBytes, locale),
                    })}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => void startScan()}
                    disabled={busy || deleting}
                  >
                    {t("large.rescan")}
                  </button>
                )
              ) : null}
            </div>
            {links ? <div className="actionbar-links">{links}</div> : null}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={selected.size === 0 || deleting || busy || scanning}
            onClick={() => setConfirmOpen(true)}
          >
            {deleting
              ? t("actions.deleting")
              : selected.size > 0
                ? t("actions.deleteSelected", { count: formatCount(selected.size, locale) })
                : t("actions.deleteToBin")}
          </button>
        </div>
      ) : null}

      <ConfirmDeleteDialog
        open={confirmOpen}
        files={selectedFiles}
        totalBytes={selectedBytes}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void confirmDelete()}
      />
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
});
