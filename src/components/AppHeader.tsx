import { useTranslation } from "react-i18next";

import type { Tab } from "./TabsBar";
import { LogoMark } from "./LogoMark";

interface AppHeaderProps {
  tab: Tab;
  scanningKind: "user" | "system" | null;
  jobRunning: boolean;
  jobCancelling: boolean;
  largeScanning: boolean;
  busy: boolean;
  onOpenHistory: () => void;
  onOpenSettings: () => void;
  onCheck: () => void;
  onFindFiles: () => void;
  onRefreshStartup: () => void;
  onCancelScan: () => void;
  onCancelClean: () => void;
  onCancelLargeScan: () => void;
}

function CancelIcon() {
  return (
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
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

export function AppHeader({
  tab,
  scanningKind,
  jobRunning,
  jobCancelling,
  largeScanning,
  busy,
  onOpenHistory,
  onOpenSettings,
  onCheck,
  onFindFiles,
  onRefreshStartup,
  onCancelScan,
  onCancelClean,
  onCancelLargeScan,
}: AppHeaderProps) {
  const { t } = useTranslation();

  let primaryButton;
  if (jobRunning) {
    primaryButton = (
      <button
        type="button"
        className="btn btn-warn"
        onClick={onCancelClean}
        disabled={jobCancelling}
      >
        <CancelIcon />
        {jobCancelling ? t("actions.cancelling") : t("actions.cancelClean")}
      </button>
    );
  } else if (scanningKind !== null) {
    primaryButton = (
      <button type="button" className="btn btn-secondary" onClick={onCancelScan}>
        <CancelIcon />
        {t("actions.cancelScan")}
      </button>
    );
  } else if (largeScanning) {
    primaryButton = (
      <button type="button" className="btn btn-secondary" onClick={onCancelLargeScan}>
        <CancelIcon />
        {t("large.cancel")}
      </button>
    );
  } else if (tab === "clean") {
    primaryButton = (
      <button type="button" className="btn btn-primary" onClick={onCheck} disabled={busy}>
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
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
        {t("actions.check")}
      </button>
    );
  } else if (tab === "large") {
    primaryButton = (
      <button type="button" className="btn btn-primary" onClick={onFindFiles} disabled={busy}>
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
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        {t("actions.findFiles")}
      </button>
    );
  } else {
    primaryButton = (
      <button type="button" className="btn btn-primary" onClick={onRefreshStartup} disabled={busy}>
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
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
        {t("actions.refresh")}
      </button>
    );
  }

  return (
    <header className="header">
      <div className="brand">
        <div className="brand-icon" aria-hidden="true">
          <LogoMark width={26} height={23} />
        </div>
        <div>
          <h1>{t("app.name")}</h1>
          <p>{t("app.tagline")}</p>
        </div>
      </div>
      <div className="header-actions">
        <button
          type="button"
          className="btn btn-secondary btn-icon"
          onClick={onOpenHistory}
          aria-label={t("history.open")}
          title={t("history.open")}
          aria-haspopup="dialog"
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
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-icon"
          onClick={onOpenSettings}
          aria-label={t("settings.open")}
          title={t("settings.open")}
          aria-haspopup="dialog"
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
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.5 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
        {primaryButton}
      </div>
    </header>
  );
}
