import { useTranslation } from "react-i18next";

import { formatBytes, formatCount } from "../lib/format";

interface BottomLinksProps {
  logOpen: boolean;
  onToggleLog: () => void;
  onCopyDiagnostics: () => void;
}

/** Log and diagnostics links shown in the bottom action bar of every tab. */
export function BottomLinks({ logOpen, onToggleLog, onCopyDiagnostics }: BottomLinksProps) {
  const { t } = useTranslation();
  return (
    <>
      <button
        type="button"
        className="bar-link"
        onClick={onToggleLog}
        aria-expanded={logOpen}
        aria-controls={logOpen ? "log-panel" : undefined}
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M8 13h8" />
          <path d="M8 17h5" />
        </svg>
        {t("log.title")}
      </button>
      <button
        type="button"
        className="bar-link"
        onClick={onCopyDiagnostics}
        title={t("log.copyDiagnostics")}
        aria-label={t("log.copyDiagnostics")}
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
        </svg>
        {t("actions.diagnostics")}
      </button>
    </>
  );
}

interface ActionBarProps {
  scanExists: boolean;
  selectableCount: number;
  selectableBytes: number;
  selectedCount: number;
  selectedBytes: number;
  logOpen: boolean;
  onToggleLog: () => void;
  onCopyDiagnostics: () => void;
  jobRunning: boolean;
  jobCancelling: boolean;
  busy: boolean;
  onClean: () => void;
  onCancelClean: () => void;
}

export function ActionBar({
  scanExists,
  selectableCount,
  selectableBytes,
  selectedCount,
  selectedBytes,
  logOpen,
  onToggleLog,
  onCopyDiagnostics,
  jobRunning,
  jobCancelling,
  busy,
  onClean,
  onCancelClean,
}: ActionBarProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  return (
    <div className="actionbar">
      <div className="actionbar-left">
        <div className="actionbar-info">
          {scanExists ? (
            <span>
              {t("clean.foundSummary", {
                count: formatCount(selectableCount, locale),
                size: formatBytes(selectableBytes, locale),
              })}
            </span>
          ) : null}
          {selectedCount > 0 ? (
            <span className="selected-count" key={`${selectedCount}:${selectedBytes}`}>
              {t("clean.selectedSummary", {
                count: formatCount(selectedCount, locale),
                size: formatBytes(selectedBytes, locale),
              })}
            </span>
          ) : null}
        </div>
        <div className="actionbar-links">
          <BottomLinks
            logOpen={logOpen}
            onToggleLog={onToggleLog}
            onCopyDiagnostics={onCopyDiagnostics}
          />
        </div>
      </div>
      {jobRunning ? (
        <button
          type="button"
          className="btn btn-warn"
          onClick={onCancelClean}
          disabled={jobCancelling}
        >
          {jobCancelling ? t("actions.cancelling") : t("actions.cancelClean")}
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-primary"
          onClick={onClean}
          disabled={selectedCount === 0 || busy}
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 7h16" />
            <path d="M9 7V4h6v3" />
            <path d="M6 7l1 13h10l1-13" />
          </svg>
          {selectedCount > 0
            ? t("actions.cleanCount", { count: formatCount(selectedCount, locale) })
            : t("actions.clean")}
        </button>
      )}
    </div>
  );
}
