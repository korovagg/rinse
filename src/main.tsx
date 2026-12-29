import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import i18n, { resolveLanguage } from "./i18n";
import { applyThemeSetting } from "./theme";
import { loadSettings } from "./lib/settings";
import "./styles.css";
import App from "./App";

async function boot() {
  // Apply the system palette immediately to avoid a wrong-colour flash while settings load.
  applyThemeSetting("system");
  const settings = await loadSettings();
  const language = resolveLanguage(
    settings.language,
    typeof navigator !== "undefined" ? navigator.language : "en",
  );
  await i18n.changeLanguage(language);
  if (typeof document !== "undefined") {
    document.documentElement.lang = language;
  }
  applyThemeSetting(settings.theme);

  createRoot(document.getElementById("root") as HTMLElement).render(
    <StrictMode>
      <App initialSettings={settings} />
    </StrictMode>,
  );
}

void boot();
