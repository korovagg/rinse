import { describe, expect, it } from "vitest";

import {
  languageFromSystemTag,
  normalizeLanguageSetting,
  resolveLanguage,
} from "./i18n";
import de from "./locales/de.json";
import en from "./locales/en.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import pl from "./locales/pl.json";
import ru from "./locales/ru.json";

const flatten = (value: unknown, prefix = ""): Array<[string, string]> => {
  if (!value || typeof value !== "object") {
    return [[prefix, String(value)]];
  }
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flatten(child, prefix ? `${prefix}.${key}` : key),
  );
};

const dictionaries = { en, ru, de, fr, es, pl };

describe("translation dictionaries", () => {
  it("have identical key sets to English", () => {
    const expected = flatten(en)
      .map(([key]) => key)
      .sort();
    for (const [locale, dictionary] of Object.entries(dictionaries)) {
      expect(
        flatten(dictionary)
          .map(([key]) => key)
          .sort(),
        locale,
      ).toEqual(expected);
    }
  });

  it("contain no empty values", () => {
    for (const [locale, dictionary] of Object.entries(dictionaries)) {
      const entries = JSON.stringify(dictionary);
      expect(entries, locale).not.toContain('""');
    }
  });

  it("declare their own locale", () => {
    for (const [locale, dictionary] of Object.entries(dictionaries)) {
      expect(dictionary.meta.locale, locale).toBe(locale);
    }
  });

  it("keep every interpolation placeholder of the English text", () => {
    const placeholders = (text: string) =>
      [...new Set([...text.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]))].sort();
    const english = new Map(flatten(en));
    for (const [locale, dictionary] of Object.entries(dictionaries)) {
      for (const [key, value] of flatten(dictionary)) {
        expect(placeholders(value), `${locale}:${key}`).toEqual(
          placeholders(english.get(key) ?? ""),
        );
      }
    }
  });
});

describe("language setting", () => {
  it("defaults to auto for missing or unknown values", () => {
    expect(normalizeLanguageSetting(null)).toBe("auto");
    expect(normalizeLanguageSetting(undefined)).toBe("auto");
    expect(normalizeLanguageSetting("")).toBe("auto");
    expect(normalizeLanguageSetting("xx")).toBe("auto");
    expect(normalizeLanguageSetting("auto")).toBe("auto");
    for (const code of ["en", "ru", "de", "fr", "es", "pl"]) {
      expect(normalizeLanguageSetting(code)).toBe(code);
    }
    expect(normalizeLanguageSetting("de-DE")).toBe("de");
    expect(normalizeLanguageSetting("pt-BR")).toBe("auto");
  });

  it("auto follows the Windows display language", () => {
    expect(resolveLanguage("auto", "ru-RU")).toBe("ru");
    expect(resolveLanguage("auto", "RU")).toBe("ru");
    expect(resolveLanguage("auto", "en-US")).toBe("en");
    expect(resolveLanguage("auto", "de-DE")).toBe("de");
    expect(resolveLanguage("auto", "fr-CA")).toBe("fr");
    expect(resolveLanguage("auto", "es-ES")).toBe("es");
    expect(resolveLanguage("auto", "pl-PL")).toBe("pl");
    expect(resolveLanguage("auto", "ja-JP")).toBe("en");
    expect(resolveLanguage("auto", null)).toBe("en");
    expect(resolveLanguage("auto", undefined)).toBe("en");
  });

  it("an explicit choice overrides the system language", () => {
    expect(resolveLanguage("en", "ru-RU")).toBe("en");
    expect(resolveLanguage("ru", "en-US")).toBe("ru");
    expect(resolveLanguage("pl", "de-DE")).toBe("pl");
  });

  it("maps system language tags to supported languages", () => {
    expect(languageFromSystemTag("ru")).toBe("ru");
    expect(languageFromSystemTag("ru-RU")).toBe("ru");
    expect(languageFromSystemTag("ru-KZ")).toBe("ru");
    expect(languageFromSystemTag("ru-BY")).toBe("ru");
    expect(languageFromSystemTag("RU_ru")).toBe("ru");
    expect(languageFromSystemTag("de-DE")).toBe("de");
    expect(languageFromSystemTag("fr-FR")).toBe("fr");
    expect(languageFromSystemTag("es-MX")).toBe("es");
    expect(languageFromSystemTag("pl")).toBe("pl");
    expect(languageFromSystemTag("uk-UA")).toBe("en");
    expect(languageFromSystemTag("")).toBe("en");
  });

  it("does not treat other languages starting with 'ru' as Russian", () => {
    expect(languageFromSystemTag("rue")).toBe("en");
    expect(languageFromSystemTag("rut")).toBe("en");
    expect(languageFromSystemTag("rue-UA")).toBe("en");
  });
});
