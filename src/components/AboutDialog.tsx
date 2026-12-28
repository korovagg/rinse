import { useId } from "react";
import { useTranslation } from "react-i18next";

import { usePresence } from "../lib/usePresence";
import { LogoMark } from "./LogoMark";
import { Modal } from "./Modal";

interface AboutDialogProps {
  open: boolean;
  appVersion: string;
  onClose: () => void;
  onOpen: (url: string) => void;
}

const REPO_URL = "https://github.com/korovagg/rinse";
const AUTHOR_URL = "https://github.com/korovagg";
const WEBSITE_URL = "https://korowin.win";

/** About window: app version, developer and project links. */
export function AboutDialog({ open, appVersion, onClose, onOpen }: AboutDialogProps) {
  const { t } = useTranslation();
  const titleId = `about-title-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const { mounted, closing } = usePresence(open);

  if (!mounted) {
    return null;
  }

  return (
    <Modal
      titleId={titleId}
      title={t("about.title")}
      onClose={onClose}
      closing={closing}
      className="about-modal"
    >
      <div className="about-header">
        <div className="about-logo" aria-hidden="true">
          <LogoMark width={36} height={32} />
        </div>
        <div>
          <div className="about-name">{t("app.name")}</div>
          <div className="about-version">
            {appVersion ? t("footer.version", { version: appVersion }) : ""}
          </div>
        </div>
      </div>
      <p className="about-description">{t("about.description")}</p>
      <dl className="about-links">
        <div className="about-row">
          <dt>{t("about.developer")}</dt>
          <dd>
            Korowin /{" "}
            <button type="button" className="link-btn" onClick={() => onOpen(AUTHOR_URL)}>
              @korovagg
            </button>
          </dd>
        </div>
        <div className="about-row">
          <dt>{t("about.website")}</dt>
          <dd>
            <button type="button" className="link-btn" onClick={() => onOpen(WEBSITE_URL)}>
              korowin.win
            </button>
          </dd>
        </div>
        <div className="about-row">
          <dt>{t("about.repository")}</dt>
          <dd>
            <button type="button" className="link-btn" onClick={() => onOpen(REPO_URL)}>
              github.com/korovagg/rinse
            </button>
          </dd>
        </div>
        <div className="about-row">
          <dt>{t("about.license")}</dt>
          <dd>
            <button
              type="button"
              className="link-btn"
              onClick={() => onOpen(`${REPO_URL}/blob/main/LICENSE`)}
            >
              MIT
            </button>
          </dd>
        </div>
        <div className="about-row">
          <dt>{t("about.issues")}</dt>
          <dd>
            <button type="button" className="link-btn" onClick={() => onOpen(`${REPO_URL}/issues`)}>
              {t("about.reportIssue")}
            </button>
          </dd>
        </div>
        <div className="about-row">
          <dt>{t("about.privacy")}</dt>
          <dd>
            <button
              type="button"
              className="link-btn"
              onClick={() => onOpen(`${REPO_URL}#privacy-and-network-endpoints`)}
            >
              {t("about.privacyPolicy")}
            </button>
          </dd>
        </div>
      </dl>
      <p className="about-made">{t("about.madeWith")}</p>
    </Modal>
  );
}
