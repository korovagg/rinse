import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { SUPPORTED_LANGUAGES, normalizeLanguageSetting, type LanguageSetting } from "../i18n";
import {
  AUTO_CLEAN_CATEGORY_IDS,
  BACKGROUND_INTERVAL_OPTIONS,
  checkExclusionInput,
  resolveAutoCleanIds,
  type ExclusionCheck,
} from "../lib/preferences";
import { usePresence } from "../lib/usePresence";
import type { ThemeSetting } from "../theme";
import { Modal } from "./Modal";
import { Switch } from "./Switch";

interface SettingsDialogProps {
  open: boolean;
  theme: ThemeSetting;
  language: LanguageSetting;
  autoScan: boolean;
  autoAppUpdates: boolean;
  backgroundChecks: boolean;
  backgroundIntervalHours: number;
  autoClean: boolean;
  autoCleanCategories: string[];
  autostart: boolean;
  startMinimized: boolean;
  exclusions: string[];
  onThemeChange: (theme: ThemeSetting) => void;
  onLanguageChange: (language: LanguageSetting) => void;
  onAutoScanChange: (enabled: boolean) => void;
  onAutoAppUpdatesChange: (enabled: boolean) => void;
  onBackgroundChecksChange: (enabled: boolean) => void;
  onBackgroundIntervalChange: (hours: number) => void;
  onAutoCleanChange: (enabled: boolean) => void;
  onAutoCleanCategoriesChange: (ids: string[]) => void;
  onAutostartChange: (enabled: boolean) => void;
  onStartMinimizedChange: (enabled: boolean) => void;
  onAddExclusion: (path: string) => void;
  onRemoveExclusion: (path: string) => void;
  onClose: () => void;
}

const THEMES: ThemeSetting[] = ["system", "light", "dark"];

type ExclusionReason = Extract<ExclusionCheck, { ok: false }>["reason"];

/** Modal settings dialog: appearance, updates and startup, scheduled auto-clean and exclusions. */
export function SettingsDialog({
  open,
  theme,
  language,
  autoScan,
  autoAppUpdates,
  backgroundChecks,
  backgroundIntervalHours,
  autoClean,
  autoCleanCategories,
  autostart,
  startMinimized,
  exclusions,
  onThemeChange,
  onLanguageChange,
  onAutoScanChange,
  onAutoAppUpdatesChange,
  onBackgroundChecksChange,
  onBackgroundIntervalChange,
  onAutoCleanChange,
  onAutoCleanCategoriesChange,
  onAutostartChange,
  onStartMinimizedChange,
  onAddExclusion,
  onRemoveExclusion,
  onClose,
}: SettingsDialogProps) {
  const { t } = useTranslation();
  const [pathInput, setPathInput] = useState("");
  const [pathError, setPathError] = useState<ExclusionReason | null>(null);
  const { mounted, closing } = usePresence(open);

  useEffect(() => {
    if (open) {
      setPathInput("");
      setPathError(null);
    }
  }, [open]);

  if (!mounted) {
    return null;
  }

  const themeLabels: Record<ThemeSetting, string> = {
    system: t("settings.themeSystem"),
    light: t("settings.themeLight"),
    dark: t("settings.themeDark"),
  };

  const intervalLabels: Record<number, string> = {
    1: t("settings.backgroundInterval1"),
    3: t("settings.backgroundInterval3"),
    6: t("settings.backgroundInterval6"),
    12: t("settings.backgroundInterval12"),
    24: t("settings.backgroundInterval24"),
  };

  const addPath = (raw: string) => {
    const check = checkExclusionInput(raw, exclusions);
    if (!check.ok) {
      setPathError(check.reason);
      return;
    }
    onAddExclusion(check.path);
    setPathInput("");
    setPathError(null);
  };

  const browse = async () => {
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: t("settings.exclusionsBrowseTitle"),
      });
      if (typeof picked === "string") {
        addPath(picked);
      }
    } catch {
      setPathError("invalid");
    }
  };

  const toggleAutoCategory = (id: string, checked: boolean) => {
    const next = checked
      ? resolveAutoCleanIds([...autoCleanCategories, id])
      : autoCleanCategories.filter((item) => item !== id);
    onAutoCleanCategoriesChange(next);
  };

  return (
    <Modal
      titleId="settings-title"
      title={t("settings.title")}
      onClose={onClose}
      closing={closing}
      className="settings-modal"
    >
      <section className="settings-card" aria-labelledby="settings-appearance-title">
        <h3 className="settings-card-title" id="settings-appearance-title">
          {t("settings.groupAppearance")}
        </h3>
        <div className="setting-row">
          <span className="setting-row-label" id="settings-theme-label">
            {t("settings.theme")}
          </span>
          <div className="segmented" role="radiogroup" aria-labelledby="settings-theme-label">
            {THEMES.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={theme === value}
                className={theme === value ? "segment segment-active" : "segment"}
                onClick={() => onThemeChange(value)}
              >
                {themeLabels[value]}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row">
          <label className="setting-row-label" htmlFor="settings-language">
            {t("settings.language")}
          </label>
          <select
            id="settings-language"
            className="settings-select"
            value={language}
            onChange={(event) => onLanguageChange(normalizeLanguageSetting(event.target.value))}
          >
            <option value="auto">{t("settings.languageAuto")}</option>
            {SUPPORTED_LANGUAGES.map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section className="settings-card" aria-labelledby="settings-updates-title">
        <h3 className="settings-card-title" id="settings-updates-title">
          {t("settings.groupUpdates")}
        </h3>
        <div className="setting-row">
          <span className="setting-row-label" id="settings-auto-scan-label">
            {t("settings.autoScan")}
          </span>
          <Switch
            checked={autoScan}
            label={t("settings.autoScan")}
            onChange={onAutoScanChange}
          />
        </div>
        <div className="setting-row">
          <span className="setting-row-label" id="settings-auto-app-updates-label">
            {t("settings.autoAppUpdates")}
          </span>
          <Switch
            checked={autoAppUpdates}
            label={t("settings.autoAppUpdates")}
            onChange={onAutoAppUpdatesChange}
          />
        </div>
        <div className="setting-row">
          <span className="setting-row-label" id="settings-background-toggle-label">
            {t("settings.backgroundChecks")}
          </span>
          <div className="setting-row-controls">
            <select
              id="settings-background-interval"
              className="settings-select settings-select-sm"
              aria-label={t("settings.backgroundInterval")}
              title={t("settings.backgroundInterval")}
              value={backgroundIntervalHours}
              disabled={!backgroundChecks}
              onChange={(event) => onBackgroundIntervalChange(Number(event.target.value))}
            >
              {BACKGROUND_INTERVAL_OPTIONS.map((hours) => (
                <option key={hours} value={hours}>
                  {intervalLabels[hours]}
                </option>
              ))}
            </select>
            <Switch
              checked={backgroundChecks}
              label={t("settings.backgroundChecks")}
              onChange={onBackgroundChecksChange}
            />
          </div>
        </div>
        <div className="setting-row">
          <span className="setting-row-label" id="settings-autostart-label">
            {t("settings.autostart")}
          </span>
          <Switch
            checked={autostart}
            label={t("settings.autostart")}
            onChange={onAutostartChange}
          />
        </div>
        <div className={`setting-row${autostart ? "" : " setting-row-disabled"}`}>
          <span className="setting-row-label" id="settings-start-minimized-label">
            {t("settings.startMinimized")}
          </span>
          <Switch
            checked={startMinimized}
            disabled={!autostart}
            label={t("settings.startMinimized")}
            onChange={onStartMinimizedChange}
          />
        </div>
      </section>

      <section className="settings-card" aria-labelledby="settings-autoclean-title">
        <h3 className="settings-card-title" id="settings-autoclean-title">
          {t("settings.groupAutoClean")}
        </h3>
        <div className="setting-row">
          <span className="setting-row-label" id="settings-auto-clean-label">
            {t("settings.autoClean")}
          </span>
          <Switch
            checked={autoClean}
            label={t("settings.autoClean")}
            onChange={onAutoCleanChange}
          />
        </div>
        <p className="setting-text setting-hint">{t("settings.autoCleanHint")}</p>
        <fieldset className="auto-clean-categories" disabled={!autoClean}>
          <legend className="setting-sublabel">{t("settings.autoCleanCategories")}</legend>
          {AUTO_CLEAN_CATEGORY_IDS.map((id) => (
            <label key={id} className="setting-check">
              <input
                type="checkbox"
                checked={autoCleanCategories.includes(id)}
                onChange={(event) => toggleAutoCategory(id, event.target.checked)}
              />
              <span>
                {t(`categories.${id}.name`)}
                {id === "recycle_bin" ? (
                  <span className="muted"> — {t("settings.autoCleanRecycleHint")}</span>
                ) : null}
              </span>
            </label>
          ))}
        </fieldset>
      </section>

      <section className="settings-card" aria-labelledby="settings-exclusions-title">
        <h3 className="settings-card-title" id="settings-exclusions-title">
          {t("settings.groupExclusions")}
        </h3>
        <p className="setting-text setting-hint">{t("settings.exclusionsHint")}</p>
        {exclusions.length === 0 ? (
          <p className="setting-text">{t("settings.exclusionsEmpty")}</p>
        ) : (
          <ul className="ignored-list">
            {exclusions.map((path) => (
              <li key={path} className="ignored-row">
                <span className="ignored-name path-text">{path}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onRemoveExclusion(path)}
                  aria-label={t("settings.exclusionsRemoveLabel", { path })}
                >
                  {t("settings.exclusionsRemove")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="exclusion-form">
          <input
            type="text"
            className="search-input exclusion-input"
            value={pathInput}
            placeholder={t("settings.exclusionsPlaceholder")}
            aria-label={t("settings.exclusionsPlaceholder")}
            aria-invalid={pathError !== null}
            onChange={(event) => {
              setPathInput(event.target.value);
              setPathError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addPath(pathInput);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => addPath(pathInput)}
            disabled={!pathInput.trim()}
          >
            {t("settings.exclusionsAdd")}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void browse()}>
            {t("settings.exclusionsBrowse")}
          </button>
        </div>
        {pathError ? (
          <p className="setting-error" role="alert">
            {t(`settings.exclusionsError.${pathError}`)}
          </p>
        ) : null}
      </section>
    </Modal>
  );
}
