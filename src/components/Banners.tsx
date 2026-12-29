import { useTranslation } from "react-i18next";

import { DismissButton } from "./DismissButton";
import { ErrorText } from "./ErrorText";
import type { AppError, CleanSummary } from "../lib/ipc";
import { formatBytes } from "../lib/format";
import type { AppUpdateState } from "../lib/useAppUpdater";

interface BannersProps {
  update: AppUpdateState;
  onShowNotes: () => void;
  onInstallUpdate: () => void;
  onDismissUpdate: () => void;
  onOpenReleases: () => void;
  scanCancelled: boolean;
  scanError: AppError | null;
  onDismissScanError: () => void;
  systemScanError: AppError | null;
  onDismissSystemScanError: () => void;
  jobError: AppError | null;
  onDismissJobError: () => void;
  cleanSummary: CleanSummary | null;
  onDismissCleanSummary: () => void;
}

export function Banners({
  update,
  onShowNotes,
  onInstallUpdate,
  onDismissUpdate,
  onOpenReleases,
  scanCancelled,
  scanError,
  onDismissScanError,
  systemScanError,
  onDismissSystemScanError,
  jobError,
  onDismissJobError,
  cleanSummary,
  onDismissCleanSummary,
}: BannersProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const showUpdateBanner =
    update.status === "available" ||
    update.status === "downloading" ||
    update.status === "installing" ||
    (update.status === "error" && update.manual === true);
  const failedCleanResults =
    cleanSummary?.results.filter((result) => result.status === "failed") ?? [];
  const showCleanBanner =
    cleanSummary !== null && (failedCleanResults.length > 0 || Boolean(cleanSummary.cancelled));

  return (
    <div className="banners">
      {showUpdateBanner ? (
        <div
          className={`banner ${update.status === "error" ? "banner-warn" : "banner-info"}`}
          role="status"
        >
          <div className="banner-text">
            {update.status === "available" ? (
              <strong>{t("updater.available", { version: update.version ?? "" })}</strong>
            ) : null}
            {update.status === "downloading" ? (
              <span>
                {typeof update.percent === "number"
                  ? t("updater.downloading", {
                      version: update.version ?? "",
                      percent: update.percent,
                    })
                  : t("updater.downloadingIndeterminate", { version: update.version ?? "" })}
              </span>
            ) : null}
            {update.status === "installing" ? <span>{t("updater.installing")}</span> : null}
            {update.status === "error" ? <span>{t("updater.checkFailed")}</span> : null}
          </div>
          <div className="banner-actions">
            {update.status === "available" ? (
              <>
                {update.notes ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={onShowNotes}>
                    {t("updater.whatsNew")}
                  </button>
                ) : null}
                <button type="button" className="btn btn-primary btn-sm" onClick={onInstallUpdate}>
                  {t("actions.installAndRestart")}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onDismissUpdate}>
                  {t("actions.later")}
                </button>
              </>
            ) : null}
            {update.status === "error" ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={onOpenReleases}
                >
                  {t("actions.openReleases")}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onDismissUpdate}>
                  {t("actions.later")}
                </button>
              </>
            ) : null}
            {update.status === "downloading" && typeof update.percent === "number" ? (
              <div className="bar banner-bar">
                <div className="bar-fill" style={{ width: `${update.percent}%` }} />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {scanCancelled ? (
        <div className="banner banner-warn" role="status">
          <div className="banner-text">
            <span>{t("status.scanCancelled")}</span>
          </div>
        </div>
      ) : null}

      {scanError ? (
        <div className="banner banner-bad" role="alert">
          <div className="banner-text">
            <ErrorText error={scanError} showDetail />
          </div>
          <DismissButton onClick={onDismissScanError} />
        </div>
      ) : null}

      {systemScanError ? (
        <div className="banner banner-bad" role="alert">
          <div className="banner-text">
            <ErrorText error={systemScanError} showDetail />
          </div>
          <DismissButton onClick={onDismissSystemScanError} />
        </div>
      ) : null}

      {jobError ? (
        <div className="banner banner-bad" role="alert">
          <div className="banner-text">
            <ErrorText error={jobError} showDetail />
          </div>
          <DismissButton onClick={onDismissJobError} />
        </div>
      ) : null}

      {showCleanBanner && cleanSummary ? (
        <div className="banner banner-warn" role="alert">
          <div className="banner-text">
            {cleanSummary.cancelled ? (
              <span>
                {t("clean.cancelledBanner", {
                  size: formatBytes(cleanSummary.freedBytes, locale),
                })}
              </span>
            ) : cleanSummary.freedBytes > 0 ? (
              <span>
                {t("clean.freedBanner", { size: formatBytes(cleanSummary.freedBytes, locale) })}
              </span>
            ) : null}
            {failedCleanResults.length > 0 ? (
              <ul className="failure-list">
                {failedCleanResults.map((result) => (
                  <li key={result.id}>
                    <strong>{t(`categories.${result.id}.name`)}</strong>
                    {result.error ? (
                      <>
                        {" "}
                        <ErrorText error={result.error} showDetail />
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <DismissButton onClick={onDismissCleanSummary} />
        </div>
      ) : null}
    </div>
  );
}
