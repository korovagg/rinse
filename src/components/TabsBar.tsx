import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export type Tab = "clean" | "large" | "startup";

interface TabsBarProps {
  tab: Tab;
  /** Number of selectable clean categories, or null before the first scan. */
  cleanCount: number | null;
  onTabChange: (tab: Tab) => void;
}

/** Tab pills with the sliding indicator. */
export function TabsBar({ tab, cleanCount, onTabChange }: TabsBarProps) {
  const { t, i18n } = useTranslation();
  const tabsRef = useRef<HTMLElement>(null);
  const [tabIndicator, setTabIndicator] = useState<{ left: number; width: number } | null>(null);

  // Slide the pill behind the active tab; the indicator width follows the label and count so
  // it stays aligned when the language or counters change.
  useLayoutEffect(() => {
    const nav = tabsRef.current;
    if (!nav) {
      return;
    }
    const measure = () => {
      const active = nav.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!active) {
        setTabIndicator(null);
        return;
      }
      const navRect = nav.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      const next = {
        left: activeRect.left - navRect.left - nav.clientLeft,
        width: activeRect.width,
      };
      setTabIndicator((previous) =>
        previous && previous.left === next.left && previous.width === next.width
          ? previous
          : next,
      );
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(nav);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [tab, i18n.language, cleanCount]);

  const tabClass = (value: Tab) => (tab === value ? "tab tab-active" : "tab");

  return (
    <div className="tabsbar">
      <nav className="tabs" role="tablist" aria-label={t("app.name")} ref={tabsRef}>
        {tabIndicator && tabIndicator.width > 0 ? (
          <span
            className="tab-indicator"
            aria-hidden="true"
            style={{
              width: tabIndicator.width,
              transform: `translateX(${tabIndicator.left}px)`,
            }}
          />
        ) : null}
        <button
          type="button"
          role="tab"
          id="tab-clean"
          aria-selected={tab === "clean"}
          aria-controls="items-panel"
          className={tabClass("clean")}
          onClick={() => onTabChange("clean")}
        >
          {t("tabs.clean")}
          {cleanCount !== null ? (
            <span className="tab-count" key={cleanCount}>
              {cleanCount}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          role="tab"
          id="tab-large"
          aria-selected={tab === "large"}
          aria-controls="items-panel"
          className={tabClass("large")}
          onClick={() => onTabChange("large")}
        >
          {t("tabs.large")}
        </button>
        <button
          type="button"
          role="tab"
          id="tab-startup"
          aria-selected={tab === "startup"}
          aria-controls="items-panel"
          className={tabClass("startup")}
          onClick={() => onTabChange("startup")}
        >
          {t("tabs.startup")}
        </button>
      </nav>
    </div>
  );
}
