import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type { AppError } from "../lib/ipc";
import { usePresence } from "../lib/usePresence";
import { Modal } from "./Modal";

interface ErrorTextProps {
  error: AppError;
  /** Extra interpolation params, e.g. `{ source: "NVIDIA" }` for `vendor_unavailable`. */
  extraParams?: Record<string, string>;
  showDetail?: boolean;
}

/** Renders a localized message for a structured backend error. Raw `detail` is never translated. */
export function ErrorText({ error, extraParams, showDetail = false }: ErrorTextProps) {
  const { t } = useTranslation();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { mounted, closing } = usePresence(detailsOpen && Boolean(error.detail));
  const params = { ...(extraParams ?? {}), ...(error.params ?? {}) };
  const message = t(`errors.${error.code}`, { ...params, defaultValue: t("errors.internal") });

  const closeDetails = () => {
    setDetailsOpen(false);
    detailsButtonRef.current?.focus();
  };

  return (
    <span className="error-text">
      <span>{message}</span>
      {showDetail && error.detail ? (
        <>
          {" "}
          <button
            ref={detailsButtonRef}
            type="button"
            className="error-details-button"
            onClick={() => setDetailsOpen(true)}
          >
            {t("errors.details")}
          </button>
        </>
      ) : null}
      {mounted && error.detail
        ? createPortal(
            <Modal
              titleId={titleId}
              title={t("errors.detailsTitle")}
              onClose={closeDetails}
              closing={closing}
              className="error-details-modal"
            >
              <pre className="error-details-text">{error.detail}</pre>
            </Modal>,
            document.body,
          )
        : null}
    </span>
  );
}
