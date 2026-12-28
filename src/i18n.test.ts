import { describe, expect, it } from "vitest";

import {
  languageFromSystemTag,
  normalizeLanguageSetting,
  resolveLanguage,
} from "./i18n";
import en from "./locales/en.json";
import ru from "./locales/ru.json";

const flatten = (value: unknown, prefix = ""): string[] => {
  if (!value || typeof value !== "object") {
    return [prefix];
  }
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flatten(child, prefix ? `${prefix}.${key}` : key),
  );
};

describe("translation dictionaries", () => {
  it("have identical key sets", () => {
    expect(flatten(ru).sort()).toEqual(flatten(en).sort());
  });

  it("contain no empty values", () => {
    for (const [locale, dictionary] of Object.entries({ en, ru })) {
      const entries = JSON.stringify(dictionary);
      expect(entries, locale).not.toContain('""');
    }
  });

  it("declare their own locale", () => {
    expect(en.meta.locale).toBe("en");
    expect(ru.meta.locale).toBe("ru");
  });
});

describe("language setting", () => {
  it("defaults to auto for missing or unknown values", () => {
    expect(normalizeLanguageSetting(null)).toBe("auto");
    expect(normalizeLanguageSetting(undefined)).toBe("auto");
    expect(normalizeLanguageSetting("")).toBe("auto");
    expect(normalizeLanguageSetting("de")).toBe("auto");
    expect(normalizeLanguageSetting("auto")).toBe("auto");
    expect(normalizeLanguageSetting("en")).toBe("en");
    expect(normalizeLanguageSetting("ru")).toBe("ru");
  });

  it("auto follows the Windows display language", () => {
    expect(resolveLanguage("auto", "ru-RU")).toBe("ru");
    expect(resolveLanguage("auto", "RU")).toBe("ru");
    expect(resolveLanguage("auto", "en-US")).toBe("en");
    expect(resolveLanguage("auto", "de-DE")).toBe("en");
    expect(resolveLanguage("auto", null)).toBe("en");
    expect(resolveLanguage("auto", undefined)).toBe("en");
  });

  it("an explicit choice overrides the system language", () => {
    expect(resolveLanguage("en", "ru-RU")).toBe("en");
    expect(resolveLanguage("ru", "en-US")).toBe("ru");
  });

  it("maps system language tags to supported languages", () => {
    expect(languageFromSystemTag("ru")).toBe("ru");
    expect(languageFromSystemTag("ru-RU")).toBe("ru");
    expect(languageFromSystemTag("ru-KZ")).toBe("ru");
    expect(languageFromSystemTag("ru-BY")).toBe("ru");
    expect(languageFromSystemTag("RU_ru")).toBe("ru");
    expect(languageFromSystemTag("uk-UA")).toBe("en");
    expect(languageFromSystemTag("")).toBe("en");
  });

  it("does not treat other languages starting with 'ru' as Russian", () => {
    expect(languageFromSystemTag("rue")).toBe("en");
    expect(languageFromSystemTag("rut")).toBe("en");
    expect(languageFromSystemTag("rue-UA")).toBe("en");
  });
});
