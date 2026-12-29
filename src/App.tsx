import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { AboutDialog } from "./components/AboutDialog";
import { ActionBar, BottomLinks } from "./components/ActionBar";
import { AppFooter } from "./components/AppFooter";
import { AppHeader } from "./components/AppHeader";
import { Banners } from "./components/Banners";
import { ConfirmCleanDialog } from "./components/ConfirmCleanDialog";
import { HistoryDialog } from "./components/HistoryDialog";
import { ItemsPanel } from "./components/ItemsPanel";
import { LargeFilesTab, type LargeFilesHandle } from "./components/LargeFilesTab";
import { LogDrawer } from "./components/LogDrawer";
import { Modal } from "./components/Modal";
import { SettingsDialog } from "./components/SettingsDialog";
import { StartupTab, type StartupHandle } from "./components/StartupTab";
import { TabsBar, type Tab } from "./components/TabsBar";
import { Toasts, type ToastMessage, type ToastTone } from "./components/Toasts";
import { applyLanguageSetting } from "./i18n";
import { applyThemeSetting, type ThemeSetting } from "./theme";
import {
  applyCleanResults,
  autoCleanIdsFor,
  cleanedIds,
  isSelectable,
  nextSelectionAfterSystemScan,
  nextSelectionAfterUserScan,
} from "./lib/clean";
import { buildDiagnostics } from "./lib/diagnostics";
import { asAppError } from "./lib/errors";
import { formatBytes } from "./lib/format";
import { isFindShortcut } from "./lib/hotkeys";
import {
  EVENTS,
  cancelClean,
  cancelLargeScan,
  cancelScan,
  cleanJunk,
  copyToClipboard,
  getAutostart,
  getLastScan,
  notifyJunk,
  onEvent,
  openDataFolder,
  openUrl,
  scanSystemJunk,
  scanUserJunk,
  setAutostart,
  setTraySize,
  takePendingCheck,
  takePendingNotificationAction,
  type AppError,
  type CategoryCleanResult,
  type CategoryScan,
  type CleanProgress,
  type CleanSummary,
  type RowState,
  type ScanProgress,
} from "./lib/ipc";
import { notify } from "./lib/notifications";
import { normalizeExclusionPath, normalizeLargeThreshold, resolveAutoCleanIds } from "./lib/preferences";
import type { Settings } from "./lib/settings";
import { useAppUpdater } from "./lib/useAppUpdater";
import { usePresence } from "./lib/usePresence";
import { useSettings } from "./lib/useSettings";

const REPO_URL = "https://github.com/korovagg/rinse";
const MAX_LOG_LINES = 500;
const STARTUP_UPDATE_DELAY_MS = 5000;

async function isWindowHidden(): Promise<boolean> {
  try {
    return !(await getCurrentWindow().isVisible());
  } catch {
    return false;
  }
}

interface AppProps {
  initialSettings: Settings;
}

export default function App({ initialSettings }: AppProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const updater = useAppUpdater();
  const { checkForUpdates } = updater;

  const [jobError, setJobError] = useState<AppError | null>(null);
  const { settings, updateSettings, replaceSettings } = useSettings(initialSettings, (error) =>
    setJobError(asAppError(error)),
  );
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const [tab, setTab] = useState<Tab>("clean");
  const [autostart, setAutostartState] = useState(false);

  // Clean tab.
  const [userScans, setUserScans] = useState<CategoryScan[] | null>(null);
  const [systemScans, setSystemScans] = useState<CategoryScan[] | null>(null);
  const [scanningKind, setScanningKind] = useState<"user" | "system" | null>(null);
  const [scanningCategories, setScanningCategories] = useState<string[]>([]);
  const [scanError, setScanError] = useState<AppError | null>(null);
  const [systemScanError, setSystemScanError] = useState<AppError | null>(null);
  const [scanCancelled, setScanCancelled] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rowStates, setRowStates] = useState<Record<string, RowState>>({});
  const [jobRunning, setJobRunning] = useState(false);
  const [jobCancelling, setJobCancelling] = useState(false);
  const [cleanSummary, setCleanSummary] = useState<CleanSummary | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Other tabs report their activity so jobs never overlap.
  const [largeState, setLargeState] = useState<{ busy: boolean; scanning: boolean }>({
    busy: false,
    scanning: false,
  });
  const [startupBusy, setStartupBusy] = useState(false);

  // Dialogs, logs, version.
  const [logs, setLogs] = useState<string[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [pendingWhatsNew, setPendingWhatsNew] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [listenersReady, setListenersReady] = useState(false);
  const [autoScanPending, setAutoScanPending] = useState(false);

  const largeRef = useRef<LargeFilesHandle>(null);
  const startupRef = useRef<StartupHandle>(null);
  const toastSeqRef = useRef(0);
  const notesPresence = usePresence(notesOpen && Boolean(updater.state.notes));
  const autoScanStartedRef = useRef(false);
  const runUserScanRef = useRef<(manual: boolean) => Promise<void>>(async () => {});
  const backgroundHandlerRef = useRef<() => Promise<void>>(async () => {});
  const notificationActionRef = useRef<() => Promise<void>>(async () => {});
  const userScansRef = useRef<CategoryScan[] | null>(userScans);
  const systemScansRef = useRef<CategoryScan[] | null>(systemScans);
  const appliedThemeRef = useRef<ThemeSetting | null>(null);
  const notifiedUpdateRef = useRef<string | null>(null);

  const pushToast = useCallback((tone: ToastTone, lines: string[]) => {
    const id = ++toastSeqRef.current;
    setToasts((previous) => [...previous.slice(-2), { id, tone, lines }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  useEffect(() => {
    userScansRef.current = userScans;
  }, [userScans]);
  useEffect(() => {
    systemScansRef.current = systemScans;
  }, [systemScans]);

  // Apply theme changes (animate cross-fades after the first resolved theme).
  useEffect(() => {
    const previous = appliedThemeRef.current;
    applyThemeSetting(settings.theme, previous !== null && previous !== settings.theme);
    appliedThemeRef.current = settings.theme;
  }, [settings.theme]);

  // Apply language changes. Persistence is handled by the settings store.
  useEffect(() => {
    applyLanguageSetting(settings.language);
  }, [settings.language]);

  useEffect(() => {
    void getVersion()
      .then((version) => setAppVersion(version))
      .catch(() => setAppVersion(""));
  }, []);

  // The window is destroyed while Rinse sits in the tray; show the last cached user scan right
  // away and let the regular startup scan refresh it in place.
  useEffect(() => {
    let cancelled = false;
    void getLastScan()
      .then((cached) => {
        if (cancelled || !cached) {
          return;
        }
        // Do not overwrite a fresher scan that finished before the cache arrived.
        setUserScans((previous) => previous ?? cached);
        setSelected((previous) =>
          nextSelectionAfterUserScan(previous, cached, systemScansRef.current),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Ctrl+F focuses the search field of the active tab unless a modal dialog is open. The
  // physical key code is used, so the shortcut works in non-Latin layouts such as Russian.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFindShortcut(event)) {
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      event.preventDefault();
      const input = document.querySelector<HTMLInputElement>(
        '.tabpanel:not([hidden]) .search-input',
      );
      if (input && !input.disabled) {
        input.focus();
        input.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Successful cleanups are transient: show a floating toast and drop the summary. When any
  // category failed or the clean was cancelled, the summary stays as a persistent banner instead.
  useEffect(() => {
    if (!cleanSummary || cleanSummary.freedBytes <= 0) {
      return;
    }
    if (
      cleanSummary.cancelled ||
      cleanSummary.results.some((result) => result.status === "failed")
    ) {
      return;
    }
    pushToast("ok", [
      t("clean.freedBanner", { size: formatBytes(cleanSummary.freedBytes, locale) }),
    ]);
    setCleanSummary(null);
  }, [cleanSummary, locale, pushToast, t]);

  // A notification click is delivered as an action kind ("junk", "auto_clean" or "updater"). The
  // handler consumes the pending action from Rust, so it works both while the window exists and
  // on the first launch triggered by clicking a toast.
  const updaterStatusRef = useRef(updater.state.status);
  useEffect(() => {
    updaterStatusRef.current = updater.state.status;
  }, [updater.state.status]);
  const consumeNotificationAction = useCallback(async () => {
    try {
      const kind = await takePendingNotificationAction();
      if (!kind) {
        return;
      }
      if (kind === "updater") {
        setPendingWhatsNew(true);
        // An already available update opens "What's new" right away via the effect below; in any
        // other state a fresh check runs first and the effect opens the dialog when it finishes.
        if (updaterStatusRef.current !== "available") {
          void checkForUpdates(false);
        }
      }
    } catch {
      // Ignore notification action failures.
    }
  }, [checkForUpdates]);
  useEffect(() => {
    notificationActionRef.current = consumeNotificationAction;
  }, [consumeNotificationAction]);

  useEffect(() => {
    if (!pendingWhatsNew) {
      return;
    }
    if (updater.state.status === "available") {
      if (updater.state.notes) {
        setNotesOpen(true);
      }
      setPendingWhatsNew(false);
    } else if (updater.state.status === "upToDate" || updater.state.status === "error") {
      setPendingWhatsNew(false);
    }
  }, [pendingWhatsNew, updater.state]);

  // Backend events: scan progress, clean progress, results, log lines, tray, notifications and
  // background ticks.
  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let disposed = false;

    const register = async () => {
      const unlistenScan = await onEvent<ScanProgress>(EVENTS.scanProgress, (progress) => {
        setScanningCategories((current) => {
          if (progress.state === "started") {
            return current.includes(progress.category) ? current : [...current, progress.category];
          }
          return current.filter((category) => category !== progress.category);
        });
      });
      const unlistenClean = await onEvent<CleanProgress>(EVENTS.cleanProgress, (progress) => {
        setRowStates((previous) => {
          const current = previous[progress.id] ?? {};
          if (progress.phase === "queued" || progress.phase === "cleaning") {
            return {
              ...previous,
              [progress.id]: { ...current, phase: progress.phase, error: null },
            };
          }
          const skippedFiles = progress.skippedFiles ?? 0;
          const status =
            progress.phase === "failed"
              ? "failed"
              : progress.phase === "skipped"
                ? "skipped"
                : progress.phase === "cancelled"
                  ? "cancelled"
                  : skippedFiles > 0
                    ? "partial"
                    : "done";
          const result: CategoryCleanResult = {
            id: progress.id,
            status,
            freedBytes: progress.freedBytes ?? 0,
            deletedFiles: progress.deletedFiles ?? 0,
            skippedFiles,
            error: progress.error ?? null,
          };
          return {
            ...previous,
            [progress.id]: { ...current, phase: undefined, result, error: progress.error ?? null },
          };
        });
      });
      const unlistenLog = await onEvent<string>(EVENTS.logLine, (line) => {
        setLogs((previous) => {
          const next = [...previous, line];
          return next.length > MAX_LOG_LINES ? next.slice(next.length - MAX_LOG_LINES) : next;
        });
      });
      const unlistenTray = await onEvent(EVENTS.trayScan, () => {
        void runUserScanRef.current(true);
      });
      const unlistenBackground = await onEvent(EVENTS.backgroundCheck, () => {
        void backgroundHandlerRef.current();
      });
      const unlistenNotification = await onEvent(EVENTS.notificationAction, () => {
        void notificationActionRef.current();
      });
      const all = [
        unlistenScan,
        unlistenClean,
        unlistenLog,
        unlistenTray,
        unlistenBackground,
        unlistenNotification,
      ];
      if (disposed) {
        all.forEach((unlisten) => unlisten());
        return;
      }
      unlisteners.push(...all);
      setListenersReady(true);
    };

    void register();
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  // Non-blocking self-update check a few seconds after startup (failures stay silent).
  useEffect(() => {
    if (!settings.autoAppUpdates) {
      return;
    }
    const timer = window.setTimeout(() => {
      void checkForUpdates(false);
    }, STARTUP_UPDATE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [settings.autoAppUpdates, checkForUpdates]);

  useEffect(() => {
    void getAutostart()
      .then((enabled) => setAutostartState(enabled))
      .catch(() => {});
  }, []);

  const scanning = scanningKind !== null;
  const busy = scanning || jobRunning;
  const anyBusy = busy || largeState.busy || startupBusy;

  const allScans = useMemo(
    () => [...(userScans ?? []), ...(systemScans ?? [])],
    [userScans, systemScans],
  );
  const selectedItems = useMemo(
    () => allScans.filter((scan) => selected.has(scan.id) && isSelectable(scan)),
    [allScans, selected],
  );
  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, scan) => sum + scan.bytes, 0),
    [selectedItems],
  );
  const selectableItems = useMemo(() => allScans.filter(isSelectable), [allScans]);
  const selectableBytes = useMemo(
    () => selectableItems.reduce((sum, scan) => sum + scan.bytes, 0),
    [selectableItems],
  );

  async function runUserScan(manual: boolean) {
    if (scanningKind !== null || jobRunning || largeState.busy || startupBusy) {
      return;
    }
    setScanningKind("user");
    setScanError(null);
    setScanningCategories([]);
    if (manual) {
      setRowStates({});
      setCleanSummary(null);
      setJobError(null);
      setSystemScanError(null);
      setSystemScans(null);
      setScanCancelled(false);
    }
    try {
      const outcome = await scanUserJunk(settingsRef.current.exclusions);
      const scans = outcome.categories;
      setUserScans(scans);
      setScanCancelled(outcome.cancelled);
      setSelected((previous) =>
        nextSelectionAfterUserScan(previous, scans, manual ? null : systemScansRef.current),
      );
      const bytes = scans.reduce((sum, scan) => sum + scan.bytes, 0);
      void setTraySize(bytes).catch(() => {});
    } catch (error) {
      if (manual) {
        setScanError(asAppError(error));
      }
    } finally {
      setScanningKind(null);
      setScanningCategories([]);
    }
  }

  async function runSystemScan() {
    if (scanningKind !== null || jobRunning || largeState.busy || startupBusy) {
      return;
    }
    setScanningKind("system");
    setSystemScanError(null);
    setScanningCategories([]);
    setScanCancelled(false);
    try {
      const outcome = await scanSystemJunk(settingsRef.current.exclusions);
      const scans = outcome.categories;
      setSystemScans(scans);
      setScanCancelled(outcome.cancelled);
      setSelected((previous) =>
        nextSelectionAfterSystemScan(previous, userScansRef.current, scans),
      );
      const bytes =
        scans.reduce((sum, scan) => sum + scan.bytes, 0) +
        (userScansRef.current ?? []).reduce((sum, scan) => sum + scan.bytes, 0);
      void setTraySize(bytes).catch(() => {});
    } catch (error) {
      setSystemScanError(asAppError(error));
    } finally {
      setScanningKind(null);
      setScanningCategories([]);
    }
  }

  async function runClean() {
    if (jobRunning || scanningKind !== null || selectedItems.length === 0) {
      return;
    }
    setConfirmOpen(false);
    setJobRunning(true);
    setJobCancelling(false);
    setJobError(null);
    setCleanSummary(null);
    setRowStates((previous) => {
      const next = { ...previous };
      for (const item of selectedItems) {
        next[item.id] = { phase: "queued", error: null };
      }
      return next;
    });
    const userIds = selectedItems.filter((item) => item.group === "user").map((item) => item.id);
    const systemIds = selectedItems.filter((item) => item.group !== "user").map((item) => item.id);
    try {
      const summary = await cleanJunk({
        userIds,
        systemIds,
        exclusions: settingsRef.current.exclusions,
        auto: false,
      });
      setCleanSummary(summary);
      setUserScans((current) => applyCleanResults(current, summary));
      setSystemScans((current) => applyCleanResults(current, summary));
      const cleaned = new Set(cleanedIds(summary));
      setSelected((previous) => {
        const next = new Set<string>();
        for (const id of previous) {
          if (!cleaned.has(id)) {
            next.add(id);
          }
        }
        return next;
      });
      setRowStates((previous) => {
        const next = { ...previous };
        for (const result of summary.results) {
          next[result.id] = {
            ...(next[result.id] ?? {}),
            phase: undefined,
            result,
            error: result.error ?? null,
          };
        }
        return next;
      });
    } catch (error) {
      setJobError(asAppError(error));
    } finally {
      setJobRunning(false);
      setJobCancelling(false);
    }
  }

  /**
   * Background tick with the window alive: measures user-level categories without elevation,
   * asks Rust for a deduplicated junk notification when the window is hidden and — when scheduled
   * auto-clean is on — cleans the selected safe user-level categories. System and advanced
   * categories are never touched here.
   */
  async function handleBackgroundCheck() {
    if (scanningKind !== null || jobRunning || largeState.busy || startupBusy || confirmOpen) {
      return;
    }
    const currentSettings = settingsRef.current;
    if (currentSettings.autoAppUpdates) {
      void checkForUpdates(false);
    }
    setScanningKind("user");
    setScanningCategories([]);
    setScanCancelled(false);
    let outcome;
    try {
      outcome = await scanUserJunk(currentSettings.exclusions);
    } catch {
      setScanningKind(null);
      setScanningCategories([]);
      return;
    }
    const scans = outcome.categories;
    setUserScans(scans);
    setScanCancelled(outcome.cancelled);
    setSelected((previous) => nextSelectionAfterUserScan(previous, scans, systemScansRef.current));
    setRowStates({});
    setCleanSummary(null);
    setScanningKind(null);
    setScanningCategories([]);

    const totalBytes = scans.reduce((sum, scan) => sum + scan.bytes, 0);
    void setTraySize(totalBytes).catch(() => {});

    const allowedIds = resolveAutoCleanIds(currentSettings.autoCleanCategories);
    const ids =
      currentSettings.autoClean && !outcome.cancelled ? autoCleanIdsFor(scans, allowedIds) : [];
    if (ids.length > 0) {
      // Claim the job slot before any further await so a user action cannot slip in between.
      setJobRunning(true);
      setJobCancelling(false);
      setJobError(null);
      setRowStates((previous) => {
        const next = { ...previous };
        for (const id of ids) {
          next[id] = { phase: "queued", error: null };
        }
        return next;
      });
    }

    const hidden = await isWindowHidden();
    if (!outcome.cancelled && totalBytes > 0 && hidden) {
      // Rust owns the dedup state (new amount / 10 % change / once per 24 hours).
      void notifyJunk(totalBytes).catch(() => {});
    }
    if (ids.length === 0) {
      return;
    }
    try {
      const summary = await cleanJunk({
        userIds: ids,
        systemIds: [],
        exclusions: settingsRef.current.exclusions,
        auto: true,
      });
      setUserScans((current) => applyCleanResults(current, summary));
      setRowStates((previous) => {
        const next = { ...previous };
        for (const result of summary.results) {
          next[result.id] = {
            ...(next[result.id] ?? {}),
            phase: undefined,
            result,
            error: result.error ?? null,
          };
        }
        return next;
      });
      if (summary.freedBytes > 0 && hidden) {
        void notify(
          t("app.name"),
          t("notifications.autoCleaned", { size: formatBytes(summary.freedBytes, locale) }),
          "auto_clean",
        );
      }
    } catch (error) {
      setJobError(asAppError(error));
    } finally {
      setJobRunning(false);
      setJobCancelling(false);
    }
  }

  // Keep the long-lived event listeners pointing at the latest closures.
  useEffect(() => {
    runUserScanRef.current = runUserScan;
    backgroundHandlerRef.current = handleBackgroundCheck;
  });

  // Automatic user-level scan on startup (no UAC), a pending tray "Scan for junk" request or a
  // pending notification click. Runs once per window mount.
  useEffect(() => {
    if (!listenersReady || autoScanStartedRef.current) {
      return;
    }
    autoScanStartedRef.current = true;
    void (async () => {
      const forced = await takePendingCheck().catch(() => false);
      await notificationActionRef.current();
      if (forced || settingsRef.current.autoScan) {
        setAutoScanPending(true);
      }
    })();
  }, [listenersReady]);

  // The other tabs report their initial load through `busy`; wait until they are idle instead of
  // silently dropping the startup scan when it races with the Startup tab's first read.
  useEffect(() => {
    if (!autoScanPending) {
      return;
    }
    if (scanningKind !== null || jobRunning || largeState.busy || startupBusy) {
      return;
    }
    setAutoScanPending(false);
    void runUserScan(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScanPending, scanningKind, jobRunning, largeState.busy, startupBusy]);

  const toggle = useCallback(
    (id: string) => {
      if (jobRunning) {
        return;
      }
      setSelected((previous) => {
        const next = new Set(previous);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
    },
    [jobRunning],
  );

  const toggleMany = useCallback(
    (ids: string[], checked: boolean) => {
      if (jobRunning) {
        return;
      }
      setSelected((previous) => {
        const next = new Set(previous);
        for (const id of ids) {
          if (checked) {
            next.add(id);
          } else {
            next.delete(id);
          }
        }
        return next;
      });
    },
    [jobRunning],
  );

  const onSettingsChange = useCallback(
    (patch: Partial<Settings>) => {
      if (
        patch.startMinimized !== undefined &&
        autostart &&
        patch.startMinimized !== settingsRef.current.startMinimized
      ) {
        void setAutostart(true, patch.startMinimized).catch((error) =>
          setJobError(asAppError(error)),
        );
      }
      updateSettings(patch);
    },
    [autostart, updateSettings],
  );

  const onAutostartChange = useCallback((enabled: boolean) => {
    void setAutostart(enabled, settingsRef.current.startMinimized)
      .then(() => setAutostartState(enabled))
      .catch((error) => setJobError(asAppError(error)));
  }, []);

  const onAddExclusion = useCallback(
    (path: string) => {
      const normalized = normalizeExclusionPath(path) ?? path;
      updateSettings((current) =>
        current.exclusions.includes(normalized)
          ? {}
          : { exclusions: [...current.exclusions, normalized] },
      );
    },
    [updateSettings],
  );

  const onRemoveExclusion = useCallback(
    (path: string) => {
      updateSettings((current) => ({
        exclusions: current.exclusions.filter((item) => item !== path),
      }));
    },
    [updateSettings],
  );

  const onThresholdChange = useCallback(
    (mb: number) => {
      updateSettings({ largeFileThresholdMb: normalizeLargeThreshold(mb) });
    },
    [updateSettings],
  );

  const onLargeBusyChange = useCallback((busyNow: boolean, scanningNow: boolean) => {
    setLargeState((previous) =>
      previous.busy === busyNow && previous.scanning === scanningNow
        ? previous
        : { busy: busyNow, scanning: scanningNow },
    );
  }, []);

  const onStartupBusyChange = useCallback((busyNow: boolean) => {
    setStartupBusy(busyNow);
  }, []);

  const onOpenLogsFolder = useCallback(() => {
    void openDataFolder("logs").catch((error) => setJobError(asAppError(error)));
  }, []);

  const onCopyDiagnostics = useCallback(async () => {
    const text = buildDiagnostics({
      appVersion,
      language: settings.language,
      platform: typeof navigator !== "undefined" ? navigator.userAgent : "",
      logs,
    });
    try {
      await copyToClipboard(text);
      pushToast("ok", [t("log.copied")]);
    } catch (error) {
      setJobError(asAppError(error));
    }
  }, [appVersion, logs, pushToast, settings.language, t]);

  const onOpen = useCallback((url: string) => {
    void openUrl(url).catch((error) => setJobError(asAppError(error)));
  }, []);

  const onCloseSettings = useCallback(() => setSettingsOpen(false), []);

  const onCancelScan = useCallback(() => {
    void cancelScan().catch((error) => setScanError(asAppError(error)));
  }, []);

  const onCancelClean = useCallback(() => {
    if (!jobRunning) {
      return;
    }
    setJobCancelling(true);
    void cancelClean().catch((error) => {
      setJobCancelling(false);
      setJobError(asAppError(error));
    });
  }, [jobRunning]);

  const onCancelLargeScan = useCallback(() => {
    void cancelLargeScan().catch((error) => setJobError(asAppError(error)));
  }, []);

  // Notify about a new Rinse version when the window is hidden in the tray. The Rust notification
  // handler brings the window up and opens "What's new" when the toast is clicked.
  useEffect(() => {
    const version = updater.state.version;
    if (updater.state.status !== "available" || !version || notifiedUpdateRef.current === version) {
      return;
    }
    notifiedUpdateRef.current = version;
    void (async () => {
      if (!(await isWindowHidden())) {
        return;
      }
      void notify(t("app.name"), t("notifications.updaterAvailable", { version }), "updater");
    })();
  }, [updater.state.status, updater.state.version, t]);

  const update = updater.state;
  const updateBusy =
    update.status === "checking" || update.status === "downloading" || update.status === "installing";
  const dismissUpdate = updater.dismiss;

  // A manual "check for app updates" that finds nothing is a transient success: show a toast.
  useEffect(() => {
    if (update.status === "upToDate" && update.manual) {
      pushToast("ok", [t("updater.upToDate")]);
      dismissUpdate();
    }
  }, [update.status, update.manual, pushToast, t, dismissUpdate]);

  const hasRowActivity = Object.values(rowStates).some((state) => state.result || state.phase);
  const allClean =
    userScans !== null &&
    systemScans !== null &&
    !hasRowActivity &&
    !allScans.some((scan) => scan.bytes > 0 || scan.error) &&
    !scanning;
  const userScanningFirstTime = scanningKind === "user" && userScans === null;

  const bottomLinks = (
    <BottomLinks
      logOpen={logOpen}
      onToggleLog={() => setLogOpen((open) => !open)}
      onCopyDiagnostics={() => void onCopyDiagnostics()}
    />
  );

  return (
    <div className="app">
      <AppHeader
        tab={tab}
        scanningKind={scanningKind}
        jobRunning={jobRunning}
        jobCancelling={jobCancelling}
        largeScanning={largeState.scanning}
        busy={anyBusy}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onCheck={() => void runUserScan(true)}
        onFindFiles={() => largeRef.current?.startScan()}
        onRefreshStartup={() => startupRef.current?.refresh()}
        onCancelScan={onCancelScan}
        onCancelClean={onCancelClean}
        onCancelLargeScan={onCancelLargeScan}
      />

      <Banners
        update={update}
        onShowNotes={() => setNotesOpen(true)}
        onInstallUpdate={() => void updater.installUpdate()}
        onDismissUpdate={updater.dismiss}
        onOpenReleases={() => onOpen(`${REPO_URL}/releases`)}
        scanCancelled={scanCancelled}
        scanError={scanError}
        onDismissScanError={() => setScanError(null)}
        systemScanError={systemScanError}
        onDismissSystemScanError={() => setSystemScanError(null)}
        jobError={jobError}
        onDismissJobError={() => setJobError(null)}
        cleanSummary={cleanSummary}
        onDismissCleanSummary={() => setCleanSummary(null)}
      />

      <TabsBar
        tab={tab}
        cleanCount={userScans !== null ? selectableItems.length : null}
        onTabChange={setTab}
      />

      <ItemsPanel
        tab={tab}
        userScans={userScans}
        systemScans={systemScans}
        scanningKind={scanningKind}
        scanningCategories={scanningCategories}
        selected={selected}
        rowStates={rowStates}
        busy={anyBusy || confirmOpen}
        userScanningFirstTime={userScanningFirstTime}
        hasRowActivity={hasRowActivity}
        allClean={allClean}
        onUserScan={() => void runUserScan(true)}
        onScanSystem={() => void runSystemScan()}
        onToggle={toggle}
        onToggleMany={toggleMany}
        actionBar={
          <ActionBar
            scanExists={userScans !== null}
            selectableCount={selectableItems.length}
            selectableBytes={selectableBytes}
            selectedCount={selectedItems.length}
            selectedBytes={selectedBytes}
            logOpen={logOpen}
            onToggleLog={() => setLogOpen((open) => !open)}
            onCopyDiagnostics={() => void onCopyDiagnostics()}
            jobRunning={jobRunning}
            jobCancelling={jobCancelling}
            busy={anyBusy}
            onClean={() => setConfirmOpen(true)}
            onCancelClean={onCancelClean}
          />
        }
        largeTab={
          <LargeFilesTab
            ref={largeRef}
            thresholdMb={settings.largeFileThresholdMb}
            exclusions={settings.exclusions}
            busy={busy}
            onThresholdChange={onThresholdChange}
            onBusyChange={onLargeBusyChange}
            links={bottomLinks}
            onToast={pushToast}
          />
        }
        startupTab={
          <StartupTab
            ref={startupRef}
            busy={busy}
            onBusyChange={onStartupBusyChange}
            links={bottomLinks}
          />
        }
      />

      {logOpen ? <LogDrawer logs={logs} onOpenLogsFolder={onOpenLogsFolder} /> : null}

      <div className="bottombar">
        <AppFooter
          appVersion={appVersion}
          onOpenAbout={() => setAboutOpen(true)}
          updateStatus={update.status}
          updateBusy={updateBusy}
          onCheckAppUpdates={() => void updater.checkForUpdates(true)}
        />
      </div>

      <SettingsDialog
        open={settingsOpen}
        settings={settings}
        autostart={autostart}
        onSettingsChange={onSettingsChange}
        onReplaceSettings={replaceSettings}
        onAutostartChange={onAutostartChange}
        onAddExclusion={onAddExclusion}
        onRemoveExclusion={onRemoveExclusion}
        onClose={onCloseSettings}
      />
      <HistoryDialog open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <AboutDialog
        open={aboutOpen}
        appVersion={appVersion}
        onClose={() => setAboutOpen(false)}
        onOpen={onOpen}
      />
      <ConfirmCleanDialog
        open={confirmOpen}
        items={selectedItems}
        totalBytes={selectedBytes}
        onConfirm={() => void runClean()}
        onCancel={() => setConfirmOpen(false)}
      />
      {notesPresence.mounted && update.notes ? (
        <Modal
          titleId="update-notes-title"
          title={t("updater.whatsNewTitle", { version: update.version ?? "" })}
          onClose={() => setNotesOpen(false)}
          closing={notesPresence.closing}
          className="update-notes-modal"
        >
          <pre className="error-details-text update-notes-text">{update.notes}</pre>
        </Modal>
      ) : null}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
