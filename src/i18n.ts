import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "./locales/en.json";
import ru from "./locales/ru.json";

export const SUPPORTED_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "ru", label: "Русский" },
] as const;

export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number]["code"];

/** "auto" follows the Windows display language; an explicit code pins the UI language. */
export type LanguageSetting = "auto" | LanguageCode;

export const DEFAULT_LANGUAGE_SETTING: LanguageSetting = "auto";
export const LANGUAGE_STORAGE_KEY = "rinse.lang";

/** Accepts only known settings; anything else (missing, old, corrupted) becomes "auto". */
export function normalizeLanguageSetting(value: string | null | undefined): LanguageSetting {
  if (value === "auto" || value === "en" || value === "ru") {
    return value;
  }
  return DEFAULT_LANGUAGE_SETTING;
}

/**
 * Maps a system language tag ("ru-RU", "en-US", "de-DE") to a supported UI language.
 * Only Russian proper is matched: `ru`, `ru-RU`, `ru-KZ`, ... — not other tags that merely
 * start with "ru" such as `rue` (Rusyn) or `rut` (Rutul).
 */
export function languageFromSystemTag(tag: string | null | undefined): LanguageCode {
  const normalized = (tag ?? "").trim().replace(/_/g, "-").toLowerCase();
  return normalized === "ru" || normalized.startsWith("ru-") ? "ru" : "en";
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

/** Saved setting, or "auto" when nothing valid is stored. */
export function readLanguageSetting(): LanguageSetting {
  try {
    return normalizeLanguageSetting(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return DEFAULT_LANGUAGE_SETTING;
  }
}

const initialSetting = readLanguageSetting();
const initialLanguage = resolveLanguage(initialSetting, systemLanguageTag());

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    ru: { translation: ru },
  },
  lng: initialLanguage,
  fallbackLng: "en",
  supportedLngs: ["en", "ru"],
  interpolation: { escapeValue: false },
  returnNull: false,
});

if (typeof document !== "undefined") {
  document.documentElement.lang = initialLanguage;
}

/**
 * Applies a language setting, remembers it and returns the effective language.
 * With "auto" the Windows display language decides: Russian → ru, everything else → en.
 */
export function applyLanguageSetting(setting: LanguageSetting): LanguageCode {
  const normalized = normalizeLanguageSetting(setting);
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage errors: the language still changes for this session.
  }
  const effective = resolveLanguage(normalized, systemLanguageTag());
  void i18n.changeLanguage(effective);
  if (typeof document !== "undefined") {
    document.documentElement.lang = effective;
  }
  return effective;
}

export default i18n;
