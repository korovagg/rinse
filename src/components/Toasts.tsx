import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export type ToastTone = "ok" | "info" | "warn" | "bad";

export interface ToastMessage {
  id: number;
  tone: ToastTone;
  lines: string[];
}

/** How long a floating toast stays on screen before it hides itself. */
export const TOAST_TTL_MS = 4000;
/** Duration of the exit animation before the toast is removed from the DOM. */
export const TOAST_EXIT_MS = 160;

function ToastIcon({ tone }: { tone: ToastTone }) {
  if (tone === "ok") {
    return (
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m8 12 2.5 2.5L16 9" />
      </svg>
    );
  }
  if (tone === "bad" || tone === "warn") {
    return (
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3 2.8 19.5h18.4L12 3Z" />
        <path d="M12 9v5" />
        <path d="M12 17.2v.1" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 7.8v.1" />
    </svg>
  );
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastMessage;
  onDismiss: (id: number) => void;
}) {
  const { t } = useTranslation();
  const [leaving, setLeaving] = useState(false);
  const dismissedRef = useRef(false);
  const exitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const dismiss = () => {
      if (dismissedRef.current) {
        return;
      }
      dismissedRef.current = true;
      setLeaving(true);
      exitTimerRef.current = window.setTimeout(() => onDismiss(toast.id), TOAST_EXIT_MS);
    };
    const timer = window.setTimeout(dismiss, TOAST_TTL_MS);
    return () => {
      window.clearTimeout(timer);
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, [toast.id, onDismiss]);

  const handleClose = () => {
    if (dismissedRef.current) {
      return;
    }
    dismissedRef.current = true;
    setLeaving(true);
    exitTimerRef.current = window.setTimeout(() => onDismiss(toast.id), TOAST_EXIT_MS);
  };

  return (
    <div
      className={`toast toast-${toast.tone}${leaving ? " toast-leaving" : ""}`}
      role={toast.tone === "bad" ? "alert" : "status"}
    >
      <span className="toast-icon" aria-hidden="true">
        <ToastIcon tone={toast.tone} />
      </span>
      <div className="toast-body">
        {toast.lines.map((line, index) => (
          <div className="toast-line" key={index}>
            {line}
          </div>
        ))}
      </div>
      <button
        type="button"
        className="toast-close"
        onClick={handleClose}
        aria-label={t("actions.dismiss")}
        title={t("actions.dismiss")}
      >
        <svg
          viewBox="0 0 24 24"
          width="13"
          height="13"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
      <span
        className="toast-progress"
        aria-hidden="true"
        style={{ animationDuration: `${TOAST_TTL_MS}ms` }}
      />
    </div>
  );
}

/** Floating notifications shown in the bottom-right corner; each hides itself after 4 seconds. */
export function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}) {
  return (
    <div className="toasts" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
