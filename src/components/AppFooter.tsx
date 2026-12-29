import { useTranslation } from "react-i18next";

import type { AppUpdateState } from "../lib/useAppUpdater";

interface AppFooterProps {
  appVersion: string;
  onOpenAbout: () => void;
  updateStatus: AppUpdateState["status"];
  updateBusy: boolean;
  onCheckAppUpdates: () => void;
}

/** Version, About link and the manual "Check for app updates" link. */
export function AppFooter({
  appVersion,
  onOpenAbout,
  updateStatus,
  updateBusy,
  onCheckAppUpdates,
}: AppFooterProps) {
  const { t } = useTranslation();
  return (
    <footer className="footer">
      <div className="footer-left">
        <span className="footer-version">
          {appVersion ? t("footer.version", { version: appVersion }) : ""}
        </span>
        <button type="button" className="link-btn" onClick={onOpenAbout}>
          {t("footer.about")}
        </button>
      </div>
      <div className="footer-right">
        <button
          type="button"
          className="link-btn"
          onClick={onCheckAppUpdates}
          disabled={updateBusy}
        >
          {updateStatus === "checking"
            ? t("updater.checking")
            : t("footer.checkAppUpdates")}
        </button>
      </div>
    </footer>
  );
}
