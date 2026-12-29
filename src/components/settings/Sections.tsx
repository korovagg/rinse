import { useState } from "react";
import { useTranslation } from "react-i18next";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import {
  SUPPORTED_LANGUAGES,
  normalizeLanguageSetting,
  type LanguageSetting,
} from "../../i18n";
import {
  AUTO_CLEAN_CATEGORY_IDS,
  BACKGROUND_INTERVAL_OPTIONS,
  checkExclusionInput,
  resolveAutoCleanIds,
  type ExclusionCheck,
} from "../../lib/preferences";
import type { Settings } from "../../lib/settings";
import type { ThemeSetting } from "../../theme";

const THEMES: ThemeSetting[] = ["system", "light", "dark"];

type ExclusionReason = Extract<ExclusionCheck, { ok: false }>["reason"];

/** Accessible on/off switch wrapping a hidden native checkbox (styled via `.toggle`). */
export function ToggleSwitch({
  id,
  checked,
  disabled = false,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="toggle">
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
    </label>
  );
}

export function AppearanceSection({
  theme,
  language,
  onThemeChange,
  onLanguageChange,
}: {
  theme: ThemeSetting;
  language: LanguageSetting;
  onThemeChange: (theme: ThemeSetting) => void;
  onLanguageChange: (language: LanguageSetting) => void;
}) {
  const { t } = useTranslation();
  const themeLabels: Record<ThemeSetting, string> = {
    system: t("settings.themeSystem"),
    light: t("settings.themeLight"),
    dark: t("settings.themeDark"),
  };
  return (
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
  );
}

export function UpdatesSection({
  settings,
  autostart,
  onSettingsChange,
  onAutostartChange,
}: {
  settings: Settings;
  autostart: boolean;
  onSettingsChange: (patch: Partial<Settings>) => void;
  onAutostartChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const intervalLabels: Record<number, string> = {
    1: t("settings.backgroundInterval1"),
    3: t("settings.backgroundInterval3"),
    6: t("settings.backgroundInterval6"),
    12: t("settings.backgroundInterval12"),
    24: t("settings.backgroundInterval24"),
  };
  return (
    <section className="settings-card" aria-labelledby="settings-updates-title">
      <h3 className="settings-card-title" id="settings-updates-title">
        {t("settings.groupUpdates")}
      </h3>
      <div className="setting-row">
        <label className="setting-row-label" htmlFor="settings-auto-scan">
          {t("settings.autoScan")}
        </label>
        <ToggleSwitch
          id="settings-auto-scan"
          checked={settings.autoScan}
          onChange={(enabled) => onSettingsChange({ autoScan: enabled })}
        />
      </div>
      <div className="setting-row">
        <label className="setting-row-label" htmlFor="settings-auto-app-updates">
          {t("settings.autoAppUpdates")}
        </label>
        <ToggleSwitch
          id="settings-auto-app-updates"
          checked={settings.autoAppUpdates}
          onChange={(enabled) => onSettingsChange({ autoAppUpdates: enabled })}
        />
      </div>
      <div className="setting-row">
        <label className="setting-row-label" htmlFor="settings-background-toggle">
          {t("settings.backgroundChecks")}
        </label>
        <div className="setting-row-controls">
          <select
            id="settings-background-interval"
            className="settings-select settings-select-sm"
            aria-label={t("settings.backgroundInterval")}
            title={t("settings.backgroundInterval")}
            value={settings.backgroundIntervalHours}
            disabled={!settings.backgroundChecks}
            onChange={(event) =>
              onSettingsChange({ backgroundIntervalHours: Number(event.target.value) })
            }
          >
            {BACKGROUND_INTERVAL_OPTIONS.map((hours) => (
              <option key={hours} value={hours}>
                {intervalLabels[hours]}
              </option>
            ))}
          </select>
          <ToggleSwitch
            id="settings-background-toggle"
            checked={settings.backgroundChecks}
            onChange={(enabled) => onSettingsChange({ backgroundChecks: enabled })}
          />
        </div>
      </div>
      <p className="setting-hint" id="settings-background-hint">
        {t("settings.backgroundHint")}
      </p>
      <div className="setting-row">
        <label className="setting-row-label" htmlFor="settings-autostart">
          {t("settings.autostart")}
        </label>
        <ToggleSwitch
          id="settings-autostart"
          checked={autostart}
          onChange={onAutostartChange}
        />
      </div>
      <div className={`setting-row${autostart ? "" : " setting-row-disabled"}`}>
        <label className="setting-row-label" htmlFor="settings-start-minimized">
          {t("settings.startMinimized")}
        </label>
        <ToggleSwitch
          id="settings-start-minimized"
          checked={settings.startMinimized}
          disabled={!autostart}
          onChange={(enabled) => onSettingsChange({ startMinimized: enabled })}
        />
      </div>
    </section>
  );
}

export function AutoCleanSection({
  settings,
  onSettingsChange,
}: {
  settings: Settings;
  onSettingsChange: (patch: Partial<Settings>) => void;
}) {
  const { t } = useTranslation();
  const toggleAutoCategory = (id: string, checked: boolean) => {
    const next = checked
      ? resolveAutoCleanIds([...settings.autoCleanCategories, id])
      : settings.autoCleanCategories.filter((item) => item !== id);
    onSettingsChange({ autoCleanCategories: next });
  };
  return (
    <section className="settings-card" aria-labelledby="settings-autoclean-title">
      <h3 className="settings-card-title" id="settings-autoclean-title">
        {t("settings.groupAutoClean")}
      </h3>
      <div className="setting-row">
        <label className="setting-row-label" htmlFor="settings-auto-clean">
          {t("settings.autoClean")}
        </label>
        <ToggleSwitch
          id="settings-auto-clean"
          checked={settings.autoClean}
          onChange={(enabled) => onSettingsChange({ autoClean: enabled })}
        />
      </div>
      <p className="setting-text setting-hint">{t("settings.autoCleanHint")}</p>
      <fieldset className="auto-clean-categories" disabled={!settings.autoClean}>
        <legend className="setting-sublabel">{t("settings.autoCleanCategories")}</legend>
        {AUTO_CLEAN_CATEGORY_IDS.map((id) => (
          <label key={id} className="setting-check">
            <input
              type="checkbox"
              checked={settings.autoCleanCategories.includes(id)}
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
  );
}

export function ExclusionsSection({
  exclusions,
  onAddExclusion,
  onRemoveExclusion,
}: {
  exclusions: string[];
  onAddExclusion: (path: string) => void;
  onRemoveExclusion: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [pathInput, setPathInput] = useState("");
  const [pathError, setPathError] = useState<ExclusionReason | null>(null);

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

  return (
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
  );
}
