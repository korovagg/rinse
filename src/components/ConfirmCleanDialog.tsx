import { useTranslation } from "react-i18next";

import { formatBytes, formatCount } from "../lib/format";
import type { CategoryScan } from "../lib/ipc";
import { usePresence } from "../lib/usePresence";
import { Modal } from "./Modal";

interface ConfirmCleanDialogProps {
  open: boolean;
  items: CategoryScan[];
  totalBytes: number;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Last confirmation before cleaning: categories, sizes, total and advanced-category warnings. */
export function ConfirmCleanDialog({ open, items, totalBytes, onConfirm, onCancel }: ConfirmCleanDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const { mounted, closing } = usePresence(open && items.length > 0);

  if (!mounted || items.length === 0) {
    return null;
  }

  const advanced = items.filter((item) => item.group === "advanced");

  return (
    <Modal
      titleId="confirm-clean-title"
      title={t("clean.confirmTitle")}
      onClose={onCancel}
      closing={closing}
      className="confirm-modal"
    >
      <p className="modal-hint">{t("clean.confirmNote")}</p>
      <ul className="confirm-list">
        {items.map((item) => (
          <li key={item.id} className="confirm-row">
            <span className="confirm-name">
              {t(`categories.${item.id}.name`)}
              {item.group === "advanced" ? (
                <span className="badge badge-advanced">{t("clean.badgeAdvanced")}</span>
              ) : item.group === "system" ? (
                <span className="badge badge-system">{t("clean.badgeSystem")}</span>
              ) : null}
            </span>
            <span className="confirm-size">{formatBytes(item.bytes, locale)}</span>
          </li>
        ))}
      </ul>
      {advanced.length > 0 ? (
        <div className="confirm-warnings" role="note">
          <div className="confirm-warnings-title">{t("clean.confirmWarningsTitle")}</div>
          <ul>
            {advanced.map((item) => (
              <li key={item.id}>
                <strong>{t(`categories.${item.id}.name`)}</strong> — {t(`categories.${item.id}.warning`)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="confirm-total">
        <span>{t("clean.confirmTotal")}</span>
        <strong>{formatBytes(totalBytes, locale)}</strong>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          {t("actions.cancel")}
        </button>
        <button type="button" className="btn btn-primary" onClick={onConfirm}>
          {t("actions.cleanCount", { count: formatCount(items.length, locale) })}
        </button>
      </div>
    </Modal>
  );
}
