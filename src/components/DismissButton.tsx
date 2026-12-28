import { useTranslation } from "react-i18next";

interface DismissButtonProps {
  onClick: () => void;
}

/** Small ✕ icon button that dismisses a notification banner (vertically centered in the banner). */
export function DismissButton({ onClick }: DismissButtonProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="banner-dismiss"
      onClick={onClick}
      aria-label={t("actions.dismiss")}
      title={t("actions.dismiss")}
    >
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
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
  );
}
