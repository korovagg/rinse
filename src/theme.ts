// Theme handling: "system" follows the Windows app theme, "light"/"dark" pin the palette.
// The resolved theme is written to <html data-theme="light|dark">; styles.css keys its dark
// variables off that attribute.

export type ThemeSetting = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const DEFAULT_THEME_SETTING: ThemeSetting = "system";
export const THEME_STORAGE_KEY = "rinse.theme";

/** Accepts only known settings; anything else (missing, old, corrupted) becomes "system". */
export function normalizeThemeSetting(value: string | null | undefined): ThemeSetting {
  if (value === "system" || value === "light" || value === "dark") {
    return value;
  }
  return DEFAULT_THEME_SETTING;
}

/** Resolves the stored setting to the palette that should be displayed. */
export function resolveTheme(setting: ThemeSetting, systemPrefersDark: boolean): ResolvedTheme {
  if (setting === "system") {
    return systemPrefersDark ? "dark" : "light";
  }
  return setting;
}

function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

/** Saved setting, or "system" when nothing valid is stored. */
export function readThemeSetting(): ThemeSetting {
  try {
    return normalizeThemeSetting(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_SETTING;
  }
}

function applyResolved(setting: ThemeSetting): ResolvedTheme {
  const resolved = resolveTheme(setting, systemPrefersDark());
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
  }
  return resolved;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function canAnimateTheme(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof document.startViewTransition === "function" &&
    !prefersReducedMotion()
  );
}

let systemListenerInstalled = false;

function ensureSystemListener(): void {
  if (systemListenerInstalled || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return;
  }
  systemListenerInstalled = true;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    // Only re-apply while the user follows the system theme.
    if (readThemeSetting() === "system") {
      applyResolved("system");
    }
  };
  if (typeof media.addEventListener === "function") {
    media.addEventListener("change", onChange);
  } else if (typeof media.addListener === "function") {
    media.addListener(onChange);
  }
}

/**
 * Applies a theme setting, remembers it and returns the resolved theme.
 * "system" follows the Windows app light/dark setting and keeps following it live.
 */
export function applyThemeSetting(setting: ThemeSetting, animate = false): ResolvedTheme {
  const normalized = normalizeThemeSetting(setting);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage errors: the theme still changes for this session.
  }
  ensureSystemListener();
  if (animate && canAnimateTheme()) {
    // Progressive enhancement: cross-fade the whole window between palettes.
    document.startViewTransition(() => {
      applyResolved(normalized);
    });
    return resolveTheme(normalized, systemPrefersDark());
  }
  return applyResolved(normalized);
}

// Apply before the first render so the window never flashes the wrong palette.
applyThemeSetting(readThemeSetting());
