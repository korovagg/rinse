import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { CleanTable } from "./CleanTable";
import type { CategoryScan, RowState } from "../lib/ipc";
import type { Tab } from "./TabsBar";

interface ItemsPanelProps {
  tab: Tab;
  userScans: CategoryScan[] | null;
  systemScans: CategoryScan[] | null;
  scanningKind: "user" | "system" | null;
  scanningCategories: string[];
  selected: Set<string>;
  rowStates: Record<string, RowState>;
  busy: boolean;
  userScanningFirstTime: boolean;
  hasRowActivity: boolean;
  allClean: boolean;
  onUserScan: () => void;
  onScanSystem: () => void;
  onToggle: (id: string) => void;
  onToggleMany: (ids: string[], checked: boolean) => void;
  actionBar: ReactNode;
  largeTab: ReactNode;
  startupTab: ReactNode;
}

/** Content area: clean states/table plus the Largest files and Startup tabs. */
export function ItemsPanel({
  tab,
  userScans,
  systemScans,
  scanningKind,
  scanningCategories,
  selected,
  rowStates,
  busy,
  userScanningFirstTime,
  hasRowActivity,
  allClean,
  onUserScan,
  onScanSystem,
  onToggle,
  onToggleMany,
  actionBar,
  largeTab,
  startupTab,
}: ItemsPanelProps) {
  const { t } = useTranslation();
  return (
    <main
      className="content"
      id="items-panel"
      role="tabpanel"
      aria-labelledby={
        tab === "clean" ? "tab-clean" : tab === "large" ? "tab-large" : "tab-startup"
      }
    >
      <div className="tabpanel" hidden={tab !== "clean"}>
        <div className="tabpanel-scroll">
          {userScanningFirstTime ? (
            <div className="state-card">
              <div className="spinner" aria-hidden="true" />
              <div className="state-title">{t("clean.scanning")}</div>
              <ul className="scanning-list">
                {scanningCategories.map((id) => (
                  <li key={id}>
                    {t("clean.scanningCategory", { category: t(`categories.${id}.name`) })}
                  </li>
                ))}
              </ul>
            </div>
          ) : !userScans ? (
            <div className="state-card">
              <div className="state-icon" aria-hidden="true">
                ✦
              </div>
              <div className="state-title">{t("clean.beforeTitle")}</div>
              <p className="state-hint">{t("clean.beforeHint")}</p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onUserScan}
                disabled={busy}
              >
                {t("actions.check")}
              </button>
            </div>
          ) : (
            !hasRowActivity &&
            allClean && (
              <div className="state-card">
                <div className="state-icon state-icon-good" aria-hidden="true">
                  ✓
                </div>
                <div className="state-title">{t("clean.cleanTitle")}</div>
                <p className="state-hint">{t("clean.cleanHint")}</p>
              </div>
            )
          )}
          {userScans &&
          !userScanningFirstTime &&
          (hasRowActivity || !allClean) ? (
            <CleanTable
              userScans={userScans}
              systemScans={systemScans}
              scanningKind={scanningKind}
              scanningCategories={scanningCategories}
              selected={selected}
              rowStates={rowStates}
              busy={busy}
              onToggle={onToggle}
              onToggleMany={onToggleMany}
              onScanSystem={onScanSystem}
            />
          ) : null}
        </div>
        {actionBar}
      </div>

      <div className="tabpanel" hidden={tab !== "large"}>
        {largeTab}
      </div>

      <div className="tabpanel" hidden={tab !== "startup"}>
        {startupTab}
      </div>
    </main>
  );
}
