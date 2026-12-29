import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import de from "./locales/de.json";
import en from "./locales/en.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import pl from "./locales/pl.json";
import ru from "./locales/ru.json";

export const SUPPORTED_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "ru", label: "Русский" },
  { code: "de", label: "Deutsch" },
  { code: "fr", label: "Français" },
  { code: "es", label: "Español" },
  { code: "pl", label: "Polski" },
] as const;

export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number]["code"];

/** "auto" follows the Windows display language; an explicit code pins the UI language. */
export type LanguageSetting = "auto" | LanguageCode;

export const DEFAULT_LANGUAGE_SETTING: LanguageSetting = "auto";

const LANGUAGE_CODES: readonly string[] = SUPPORTED_LANGUAGES.map((item) => item.code);

/** Accepts only known settings; anything else (missing, old, corrupted) becomes "auto". */
export function normalizeLanguageSetting(value: string | null | undefined): LanguageSetting {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "auto") {
    return "auto";
  }
  const base = normalized.replace(/_/g, "-").split("-")[0];
  if (LANGUAGE_CODES.includes(base)) {
    return base as LanguageCode;
  }
  return DEFAULT_LANGUAGE_SETTING;
}

/**
 * Maps a system language tag ("ru-RU", "en-US", "de-DE") to a supported UI language.
 * Only exact language prefixes are matched: `ru` matches `ru-RU`, but `rue` (Rusyn) does not.
 */
export function languageFromSystemTag(tag: string | null | undefined): LanguageCode {
  const normalized = (tag ?? "").trim().replace(/_/g, "-").toLowerCase();
  const base = normalized.split("-")[0];
  return LANGUAGE_CODES.includes(base) ? (base as LanguageCode) : "en";
}

/** Resolves the stored setting to the language that should be displayed. */
export function resolveLanguage(
  setting: LanguageSetting,
  systemTag: string | null | undefined,
): LanguageCode {
  return setting === "auto" ? languageFromSystemTag(systemTag) : setting;
}

function systemLanguageTag(): string {
  return typeof navigator !== "undefined" ? navigator.language : "en";
}

const initialLanguage = resolveLanguage(DEFAULT_LANGUAGE_SETTING, systemLanguageTag());

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    ru: { translation: ru },
    de: { translation: de },
    fr: { translation: fr },
    es: { translation: es },
    pl: { translation: pl },
  },
  lng: initialLanguage,
  fallbackLng: "en",
  supportedLngs: [...LANGUAGE_CODES],
  interpolation: { escapeValue: false },
  returnNull: false,
});

if (typeof document !== "undefined") {
  document.documentElement.lang = initialLanguage;
}

/**
 * Applies a language setting to the running UI and returns the effective language. Persistence
 * is handled by the Rust-owned settings store (`save_settings`).
 */
export function applyLanguageSetting(setting: LanguageSetting): LanguageCode {
  const normalized = normalizeLanguageSetting(setting);
  const effective = resolveLanguage(normalized, systemLanguageTag());
  void i18n.changeLanguage(effective);
  if (typeof document !== "undefined") {
    document.documentElement.lang = effective;
  }
  return effective;
}

export default i18n;
