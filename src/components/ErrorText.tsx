import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type { AppError } from "../lib/ipc";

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
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const params = { ...(extraParams ?? {}), ...(error.params ?? {}) };
  const message = t(`errors.${error.code}`, { ...params, defaultValue: t("errors.internal") });

  useEffect(() => {
    if (!detailsOpen) {
      return;
    }
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDetailsOpen(false);
        detailsButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [detailsOpen]);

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
      {detailsOpen && error.detail
        ? createPortal(
            <div
              className="modal-backdrop"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  closeDetails();
                }
              }}
            >
              <div
                className="modal error-details-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
              >
                <div className="modal-head">
                  <h2 id={titleId}>{t("errors.detailsTitle")}</h2>
                  <button
                    ref={closeRef}
                    type="button"
                    className="modal-close"
                    onClick={closeDetails}
                    aria-label={t("actions.close")}
                    title={t("actions.close")}
                  >
                    ✕
                  </button>
                </div>
                <pre className="error-details-text">{error.detail}</pre>
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
