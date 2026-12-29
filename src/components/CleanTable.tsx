import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { isSelectable } from "../lib/clean";
import { formatBytes, formatCount } from "../lib/format";
import type { CategoryGroup, CategoryScan, RowState } from "../lib/ipc";
import { ErrorText } from "./ErrorText";
import { SelectAllCheckbox } from "./SelectAllCheckbox";

interface CleanTableProps {
  userScans: CategoryScan[];
  systemScans: CategoryScan[] | null;
  scanningKind: "user" | "system" | null;
  scanningCategories: string[];
  selected: Set<string>;
  rowStates: Record<string, RowState>;
  busy: boolean;
  onToggle: (id: string) => void;
  onToggleMany: (ids: string[], checked: boolean) => void;
  onScanSystem: () => void;
}

function ShieldIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3 5 6v6c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6l-7-3z" />
    </svg>
  );
}

interface SectionHeaderProps {
  label: string;
  hint?: string;
  scans: CategoryScan[];
  selected: Set<string>;
  disabled: boolean;
  open: boolean;
  onToggle: () => void;
  onToggleMany: (ids: string[], checked: boolean) => void;
  action?: ReactNode;
}

function SectionHeader({
  label,
  hint,
  scans,
  selected,
  disabled,
  open,
  onToggle,
  onToggleMany,
  action,
}: SectionHeaderProps) {
  const { t } = useTranslation();
  const selectable = scans.filter(isSelectable).map((scan) => scan.id);
  const selectedCount = selectable.filter((id) => selected.has(id)).length;
  const all = selectable.length > 0 && selectedCount === selectable.length;
  const some = selectedCount > 0 && !all;
  return (
    <tr className="section-row">
      <td className="col-check">
        <SelectAllCheckbox
          checked={all}
          indeterminate={some}
          disabled={disabled || !open || selectable.length === 0}
          label={t("clean.selectAll", { section: label })}
          onChange={(next) => onToggleMany(selectable, next)}
        />
      </td>
      <td colSpan={3}>
        <div className="section-head">
          <span className="section-head-text">
            <button
              type="button"
              className="section-toggle"
              aria-expanded={open}
              onClick={onToggle}
            >
              <span
                className={open ? "section-chevron section-chevron-open" : "section-chevron"}
                aria-hidden="true"
              >
                ▸
              </span>
              <span className="section-title">{label}</span>
            </button>
            {hint ? <span className="section-hint">{hint}</span> : null}
          </span>
          {action ? <span className="section-action">{action}</span> : null}
        </div>
      </td>
    </tr>
  );
}

interface CategoryRowProps {
  scan: CategoryScan;
  selected: boolean;
  rowState: RowState | undefined;
  scanning: boolean;
  busy: boolean;
  onToggle: (id: string) => void;
}

function CategoryRow({ scan, selected, rowState, scanning, busy, onToggle }: CategoryRowProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const name = t(`categories.${scan.id}.name`);
  const description = t(`categories.${scan.id}.description`);
  const hint = t(`categories.${scan.id}.hint`, { defaultValue: "" });
  const selectable = isSelectable(scan);
  const checked = selected && selectable;
  const result = rowState?.result;
  const phase = rowState?.phase;
  const error = rowState?.error ?? scan.error ?? null;
  // Hibernation acts on a single system file and restore points act on shadow copies: the
  // "Files: N" line would be misleading there.
  const showFiles = scan.id !== "hibernation" && scan.id !== "restore_points";

  let status: ReactNode = null;
  if (scanning) {
    status = <span className="status-queued">{t("clean.rowScanning")}</span>;
  } else if (phase === "queued") {
    status = <span className="status-queued">{t("clean.rowQueued")}</span>;
  } else if (phase === "cleaning") {
    status = (
      <div className="status-progress">
        <span className="status-label">{t("clean.rowCleaning")}</span>
        <div className="bar">
          <div className="bar-fill bar-indeterminate" />
        </div>
      </div>
    );
  } else if (result) {
    const size = formatBytes(result.freedBytes, locale);
    if (result.status === "done") {
      status = <span className="pill pill-good">{t("clean.result.done", { size })}</span>;
    } else if (result.status === "partial") {
      status = (
        <>
          <span className="pill pill-warn">{t("clean.result.partial", { size })}</span>
          {result.skippedFiles > 0 ? (
            <div className="cell-sub">{t("clean.result.skippedFiles", { count: formatCount(result.skippedFiles, locale) })}</div>
          ) : null}
        </>
      );
    } else if (result.status === "failed") {
      status = (
        <div className="status-failed">
          <span className="pill pill-bad">{t("clean.result.failed")}</span>
          {result.error ? <ErrorText error={result.error} showDetail /> : null}
        </div>
      );
    } else if (result.status === "cancelled") {
      status = (
        <div className="status-failed status-cancelled">
          <span className="pill pill-muted">
            {result.freedBytes > 0
              ? t("clean.result.cancelledPartial", { size })
              : t("clean.result.cancelled")}
          </span>
        </div>
      );
    } else {
      status = <span className="pill pill-muted">{t("clean.result.skipped")}</span>;
    }
  } else if (error) {
    status = (
      <span className="status-error">
        <ErrorText error={error} showDetail />
      </span>
    );
  }

  const classes = ["row"];
  if (selectable) {
    classes.push("row-selectable");
  }
  if (checked) {
    classes.push("row-selected");
  }
  if (!selectable && !result && !error) {
    classes.push("row-current");
  }
  const statusKey = scanning
    ? "scanning"
    : phase === "queued"
      ? "queued"
      : phase === "cleaning"
        ? "cleaning"
        : result
          ? `${result.status}:${result.freedBytes}`
          : error
            ? "error"
            : "none";

  return (
    <tr className={classes.join(" ")}>
      <td className="col-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={busy || !selectable || scanning}
          aria-label={t("clean.selectCategory", { name })}
          onChange={() => onToggle(scan.id)}
        />
      </td>
      <td>
        <div className="item-name">{name}</div>
        <div className="item-desc">{description}</div>
        {hint ? <div className="item-hint">{hint}</div> : null}
        {scan.group !== "user" ? (
          <div className="item-meta">
            <span className={scan.group === "advanced" ? "badge badge-advanced" : "badge badge-system"}>
              {scan.group === "advanced" ? t("clean.badgeAdvanced") : t("clean.badgeSystem")}
            </span>
          </div>
        ) : null}
      </td>
      <td className="col-size cell-right">
        <div className="version">{scan.error ? "—" : formatBytes(scan.bytes, locale)}</div>
        {!scan.error && showFiles && scan.bytes > 0 ? (
          <div className="cell-sub">{t("clean.filesLabel", { count: formatCount(scan.files, locale) })}</div>
        ) : null}
      </td>
      <td className="col-clean-status">
        <div className="status-slot" key={statusKey}>
          {status}
        </div>
      </td>
    </tr>
  );
}

/**
 * Cleanup categories grouped into user, system and advanced sections. System and advanced
 * categories are measured on demand in the elevated helper; before that the system section shows
 * a button that asks for administrator approval.
 */
export function CleanTable({
  userScans,
  systemScans,
  scanningKind,
  scanningCategories,
  selected,
  rowStates,
  busy,
  onToggle,
  onToggleMany,
  onScanSystem,
}: CleanTableProps) {
  const { t } = useTranslation();
  const [openSections, setOpenSections] = useState<Record<CategoryGroup, boolean>>({
    user: true,
    system: true,
    advanced: true,
  });
  const toggleSection = (group: CategoryGroup) =>
    setOpenSections((previous) => ({ ...previous, [group]: !previous[group] }));

  const renderGroup = (group: CategoryGroup) =>
    (systemScans ?? [])
      .filter((scan) => scan.group === group)
      .map((scan) => (
        <CategoryRow
          key={scan.id}
          scan={scan}
          selected={selected.has(scan.id)}
          rowState={rowStates[scan.id]}
          scanning={scanningCategories.includes(scan.id)}
          busy={busy}
          onToggle={onToggle}
        />
      ));

  const systemGroup = (systemScans ?? []).filter((scan) => scan.group === "system");
  const advancedGroup = (systemScans ?? []).filter((scan) => scan.group === "advanced");

  return (
    <div className="table-wrap">
      <table className="items-table clean-table">
        <thead>
          <tr>
            <th className="col-check">
              <span className="sr-only">{t("clean.selectColumn")}</span>
            </th>
            <th className="col-name">{t("clean.table.category")}</th>
            <th className="col-size cell-right">{t("clean.table.size")}</th>
            <th className="col-clean-status">{t("clean.table.status")}</th>
          </tr>
        </thead>
        <tbody>
          {userScans.length > 0 ? (
            <>
              <SectionHeader
                label={t("clean.sections.user")}
                scans={userScans}
                selected={selected}
                disabled={busy}
                open={openSections.user}
                onToggle={() => toggleSection("user")}
                onToggleMany={onToggleMany}
              />
              {openSections.user
                ? userScans.map((scan) => (
                    <CategoryRow
                      key={scan.id}
                      scan={scan}
                      selected={selected.has(scan.id)}
                      rowState={rowStates[scan.id]}
                      scanning={scanningCategories.includes(scan.id)}
                      busy={busy}
                      onToggle={onToggle}
                    />
                  ))
                : null}
            </>
          ) : null}

          {systemScans === null ? (
            <tr className="section-row section-elevated">
              <td className="col-check" />
              <td colSpan={3}>
                <div className="elevated-prompt">
                  <div>
                    <div className="section-title">{t("clean.sections.system")}</div>
                    <div className="section-hint">{t("clean.checkSystemHint")}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onScanSystem}
                    disabled={busy}
                  >
                    <ShieldIcon />
                    {scanningKind === "system" ? t("clean.checkingSystem") : t("clean.checkSystem")}
                  </button>
                </div>
              </td>
            </tr>
          ) : (
            <>
              {systemGroup.length > 0 ? (
                <>
                  <SectionHeader
                    label={t("clean.sections.system")}
                    hint={t("clean.sections.systemHint")}
                    scans={systemGroup}
                    selected={selected}
                    disabled={busy}
                    open={openSections.system}
                    onToggle={() => toggleSection("system")}
                    onToggleMany={onToggleMany}
                    action={
                      <button
                        type="button"
                        className="link-btn"
                        onClick={onScanSystem}
                        disabled={busy}
                      >
                        {scanningKind === "system" ? t("clean.checkingSystem") : t("clean.recheckSystem")}
                      </button>
                    }
                  />
                  {openSections.system ? renderGroup("system") : null}
                </>
              ) : null}
              {advancedGroup.length > 0 ? (
                <>
                  <SectionHeader
                    label={t("clean.sections.advanced")}
                    hint={t("clean.sections.advancedHint")}
                    scans={advancedGroup}
                    selected={selected}
                    disabled={busy}
                    open={openSections.advanced}
                    onToggle={() => toggleSection("advanced")}
                    onToggleMany={onToggleMany}
                  />
                  {openSections.advanced ? renderGroup("advanced") : null}
                </>
              ) : null}
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}
