import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ErrorText } from "./ErrorText";
import { Modal } from "./Modal";
import { asAppError } from "../lib/errors";
import { formatBytes, formatCount, formatTimestamp } from "../lib/format";
import { getHistory, type AppError, type HistoryEntry } from "../lib/ipc";
import { usePresence } from "../lib/usePresence";

interface HistoryDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Local cleanup history, newest first. */
export function HistoryDialog({ open, onClose }: HistoryDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const { mounted, closing } = usePresence(open);

  const refresh = useCallback(async () => {
    try {
      setEntries(await getHistory());
    } catch (caught) {
      setError(asAppError(caught));
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    setError(null);
    setEntries(null);
    void refresh();
  }, [open, refresh]);

  if (!mounted) {
    return null;
  }

  return (
    <Modal
      titleId="history-title"
      title={t("history.title")}
      onClose={onClose}
      closing={closing}
      className="history-modal"
    >
      {error ? (
        <div className="modal-error">
          <ErrorText error={error} showDetail />
        </div>
      ) : null}
      {entries === null ? (
        <div className="muted">{t("history.loading")}</div>
      ) : entries.length === 0 ? (
        <div className="muted">{t("history.empty")}</div>
      ) : (
        <ul className="history-list">
          {entries.map((entry, index) => (
            <li key={`${entry.timestamp}-${index}`} className="history-row">
              <div className="history-main">
                <span className="history-name">
                  {entry.kind === "large_files"
                    ? t("history.largeFilesLine", {
                        count: formatCount(entry.files ?? 0, locale),
                        size: formatBytes(entry.bytes, locale),
                      })
                    : t("history.freedLine", { size: formatBytes(entry.bytes, locale) })}
                </span>
                {entry.categories.length > 0 ? (
                  <span className="history-versions">
                    {entry.categories.map((category) => t(`categories.${category.id}.name`)).join(", ")}
                  </span>
                ) : null}
                <span className="history-time">{formatTimestamp(entry.timestamp, locale)}</span>
              </div>
              <span className="history-tags">
                {entry.cancelled ? (
                  <span className="pill pill-warn">{t("history.cancelled")}</span>
                ) : null}
                <span className={entry.kind === "auto_clean" ? "pill pill-good" : "pill pill-muted"}>
                  {t(`history.kind.${entry.kind}`)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refresh()}>
          {t("history.refresh")}
        </button>
      </div>
    </Modal>
  );
}
