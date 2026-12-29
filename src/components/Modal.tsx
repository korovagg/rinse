import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useFocusTrap } from "../lib/useFocusTrap";

interface ModalProps {
  titleId: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  /** True while the dialog is playing its exit animation. */
  closing?: boolean;
}

/** Shared modal shell: backdrop click, Escape key, focus trap and a focused close button. */
export function Modal({ titleId, title, onClose, children, className, closing = false }: ModalProps) {
  const { t } = useTranslation();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const closingRef = useRef(closing);
  useFocusTrap(dialogRef, true);

  useEffect(() => {
    onCloseRef.current = onClose;
    closingRef.current = closing;
  });

  // Focus and the Escape listener are set up once per mount: parent re-renders (log lines,
  // progress updates) must not move focus back to the close button.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && closingRef.current) {
        return;
      }
      if (event.key === "Escape") {
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (previous && previous.isConnected) {
        previous.focus();
      }
    };
  }, []);

  return (
    <div
      className={closing ? "modal-backdrop modal-closing" : "modal-backdrop"}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !closing) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className={`modal${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button
            ref={closeRef}
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label={t("actions.close")}
            title={t("actions.close")}
          >
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
