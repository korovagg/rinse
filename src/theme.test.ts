import { describe, expect, it } from "vitest";

import { normalizeThemeSetting, resolveTheme } from "./theme";

describe("theme setting", () => {
  it("defaults to system for missing or unknown values", () => {
    expect(normalizeThemeSetting(null)).toBe("system");
    expect(normalizeThemeSetting(undefined)).toBe("system");
    expect(normalizeThemeSetting("")).toBe("system");
    expect(normalizeThemeSetting("blue")).toBe("system");
    expect(normalizeThemeSetting("system")).toBe("system");
    expect(normalizeThemeSetting("light")).toBe("light");
    expect(normalizeThemeSetting("dark")).toBe("dark");
  });

  it("system follows the Windows app theme", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("an explicit choice overrides the Windows app theme", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
  });
});
