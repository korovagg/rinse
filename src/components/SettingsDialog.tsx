import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ErrorText } from "./ErrorText";
import { Modal } from "./Modal";
import {
  AppearanceSection,
  AutoCleanSection,
  ExclusionsSection,
  UpdatesSection,
} from "./settings/Sections";
import { asAppError } from "../lib/errors";
import { copyToClipboard, type AppError } from "../lib/ipc";
import { parseSettingsImport, type Settings } from "../lib/settings";
import { usePresence } from "../lib/usePresence";

export interface SettingsDialogProps {
  open: boolean;
  settings: Settings;
  autostart: boolean;
  onSettingsChange: (patch: Partial<Settings>) => void;
  onReplaceSettings: (value: unknown) => void;
  onAutostartChange: (enabled: boolean) => void;
  onAddExclusion: (path: string) => void;
  onRemoveExclusion: (path: string) => void;
  onClose: () => void;
}

type Notice = { tone: "ok" | "bad"; text?: string; error?: AppError };

/** Modal settings dialog: appearance, startup/background, scheduled auto-clean, exclusions. */
export function SettingsDialog({
  open,
  settings,
  autostart,
  onSettingsChange,
  onReplaceSettings,
  onAutostartChange,
  onAddExclusion,
  onRemoveExclusion,
  onClose,
}: SettingsDialogProps) {
  const { t } = useTranslation();
  const { mounted, closing } = usePresence(open);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importInvalid, setImportInvalid] = useState(false);

  useEffect(() => {
    if (open) {
      setNotice(null);
      setImportOpen(false);
      setImportText("");
      setImportInvalid(false);
    }
  }, [open]);

  if (!mounted) {
    return null;
  }

  const copySettings = async () => {
    setNotice(null);
    try {
      await copyToClipboard(JSON.stringify(settings, null, 2));
      setNotice({ tone: "ok", text: t("settings.exported") });
    } catch (error) {
      setNotice({ tone: "bad", error: asAppError(error) });
    }
  };

  const applyImport = () => {
    const parsed = parseSettingsImport(importText);
    if (!parsed) {
      setImportInvalid(true);
      return;
    }
    onReplaceSettings(parsed);
    setImportInvalid(false);
    setImportOpen(false);
    setImportText("");
    setNotice({ tone: "ok", text: t("settings.imported") });
  };

  return (
    <Modal
      titleId="settings-title"
      title={t("settings.title")}
      onClose={onClose}
      closing={closing}
      className="settings-modal"
    >
      <AppearanceSection
        theme={settings.theme}
        language={settings.language}
        onThemeChange={(theme) => onSettingsChange({ theme })}
        onLanguageChange={(language) => onSettingsChange({ language })}
      />
      <UpdatesSection
        settings={settings}
        autostart={autostart}
        onSettingsChange={onSettingsChange}
        onAutostartChange={onAutostartChange}
      />
      <AutoCleanSection settings={settings} onSettingsChange={onSettingsChange} />
      <ExclusionsSection
        exclusions={settings.exclusions}
        onAddExclusion={onAddExclusion}
        onRemoveExclusion={onRemoveExclusion}
      />

      {importOpen ? (
        <section className="settings-card settings-import-card" aria-labelledby="settings-import-title">
          <h3 className="settings-card-title" id="settings-import-title">
            {t("settings.importTitle")}
          </h3>
          <p className="setting-hint setting-hint-top">{t("settings.importHint")}</p>
          <textarea
            className="settings-import-text"
            aria-label={t("settings.importTextLabel")}
            value={importText}
            rows={6}
            spellCheck={false}
            onChange={(event) => {
              setImportText(event.target.value);
              setImportInvalid(false);
            }}
          />
          {importInvalid ? (
            <p className="settings-import-error" role="alert">
              {t("settings.importInvalid")}
            </p>
          ) : null}
          <div className="settings-import-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!importText.trim()}
              onClick={applyImport}
            >
              {t("actions.apply")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setImportOpen(false)}
            >
              {t("actions.cancel")}
            </button>
          </div>
        </section>
      ) : null}

      {notice ? (
        <div
          className={notice.tone === "ok" ? "settings-notice" : "settings-notice settings-notice-bad"}
          role="status"
        >
          {notice.error ? <ErrorText error={notice.error} showDetail /> : notice.text}
        </div>
      ) : null}

      <div className="settings-footer">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => void copySettings()}
        >
          {t("actions.copySettings")}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            setImportOpen((value) => !value);
            setImportInvalid(false);
            setNotice(null);
          }}
          aria-expanded={importOpen}
        >
          {t("actions.importSettings")}
        </button>
      </div>
    </Modal>
  );
}
