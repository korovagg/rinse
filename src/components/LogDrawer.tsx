import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

interface LogDrawerProps {
  logs: string[];
  onOpenLogsFolder: () => void;
}

export function LogDrawer({ logs, onOpenLogsFolder }: LogDrawerProps) {
  const { t } = useTranslation();
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "end" });
  }, [logs]);

  return (
    <section className="logdrawer" aria-label={t("log.title")}>
      <div className="logdrawer-head">
        <span className="logdrawer-title">
          {t("log.title")}
          {logs.length > 0 ? ` (${logs.length})` : ""}
        </span>
        <div className="logdrawer-actions">
          <button type="button" className="link-btn" onClick={onOpenLogsFolder}>
            {t("log.openFolder")}
          </button>
        </div>
      </div>
      <div className="logpanel" id="log-panel" role="log" aria-live="polite">
        {logs.length === 0 ? (
          <div className="muted">{t("log.empty")}</div>
        ) : (
          logs.map((line, index) => (
            <div className="logline" key={`${index}-${line.slice(0, 16)}`}>
              {line}
            </div>
          ))
        )}
        <div ref={logEndRef} />
      </div>
    </section>
  );
}
