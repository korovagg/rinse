import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { AboutDialog } from "./components/AboutDialog";
import { CleanTable } from "./components/CleanTable";
import { ConfirmCleanDialog } from "./components/ConfirmCleanDialog";
import { DismissButton } from "./components/DismissButton";
import { ErrorText } from "./components/ErrorText";
import { HistoryDialog } from "./components/HistoryDialog";
import { LargeFilesTab, type LargeFilesHandle } from "./components/LargeFilesTab";
import { LogoMark } from "./components/LogoMark";
import { Modal } from "./components/Modal";
import { SettingsDialog } from "./components/SettingsDialog";
import { StartupTab, type StartupHandle } from "./components/StartupTab";
import { Toasts, type ToastMessage, type ToastTone } from "./components/Toasts";
import {
  applyLanguageSetting,
  normalizeLanguageSetting,
  readLanguageSetting,
  type LanguageSetting,
} from "./i18n";
import { applyThemeSetting, readThemeSetting, type ThemeSetting } from "./theme";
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
import { formatBytes, formatCount } from "./lib/format";
import { isFindShortcut } from "./lib/hotkeys";
import {
  EVENTS,
  cleanJunk,
  copyToClipboard,
  getAutostart,
  getLastScan,
  onEvent,
  openDataFolder,
  openUrl,
  scanSystemJunk,
  scanUserJunk,
  setAutostart,
  setTraySize,
  syncBackgroundPrefs,
  takePendingCheck,
  type AppError,
  type CategoryCleanResult,
  type CategoryScan,
  type CleanProgress,
  type CleanSummary,
  type RowState,
  type ScanProgress,
} from "./lib/ipc";
import { notify } from "./lib/notifications";
import {
  normalizeBackgroundInterval,
  normalizeLargeThreshold,
  readAutoAppUpdatesSetting,
  readAutoCleanCategories,
  readAutoCleanSetting,
  readAutoScanSetting,
  readBackgroundChecksSetting,
  readBackgroundIntervalHours,
  readExclusions,
  readLargeThresholdMb,
  readStartMinimizedSetting,
  resolveAutoCleanIds,
  writeAutoAppUpdatesSetting,
  writeAutoCleanCategories,
  writeAutoCleanSetting,
  writeAutoScanSetting,
  writeBackgroundChecksSetting,
  writeBackgroundIntervalHours,
  writeExclusions,
  writeLargeThresholdMb,
  writeStartMinimizedSetting,
} from "./lib/preferences";
import { useAppUpdater } from "./lib/useAppUpdater";
import { usePresence } from "./lib/usePresence";

const REPO_URL = "https://github.com/korovagg/rinse";
const MAX_LOG_LINES = 500;
const STARTUP_UPDATE_DELAY_MS = 5000;

type Tab = "clean" | "large" | "startup";

async function isWindowHidden(): Promise<boolean> {
  try {
    return !(await getCurrentWindow().isVisible());
  } catch {
    return false;
  }
}

export default function App() {
  const { t, i18n } = useTranslation();
  const resolvedLanguage = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const locale = resolvedLanguage;
  const updater = useAppUpdater();
  const { checkForUpdates } = updater;

  const [tab, setTab] = useState<Tab>("clean");
  const [languageSetting, setLanguageSetting] = useState<LanguageSetting>(() =>
    readLanguageSetting(),
  );
  const [themeSetting, setThemeSetting] = useState<ThemeSetting>(() => readThemeSetting());

  // Preferences (localStorage).
  const [autoScan, setAutoScan] = useState<boolean>(() => readAutoScanSetting());
  const [autoAppUpdates, setAutoAppUpdates] = useState<boolean>(() => readAutoAppUpdatesSetting());
  const [backgroundChecks, setBackgroundChecksState] = useState<boolean>(() =>
    readBackgroundChecksSetting(),
  );
  const [backgroundIntervalHours, setBackgroundIntervalHours] = useState<number>(() =>
    readBackgroundIntervalHours(),
  );
  const [startMinimized, setStartMinimized] = useState<boolean>(() => readStartMinimizedSetting());
  const [autoClean, setAutoClean] = useState<boolean>(() => readAutoCleanSetting());
  const [autoCleanCategories, setAutoCleanCategories] = useState<string[]>(() =>
    readAutoCleanCategories(),
  );
  const [exclusions, setExclusions] = useState<string[]>(() => readExclusions());
  const [largeThresholdMb, setLargeThresholdMb] = useState<number>(() => readLargeThresholdMb());
  const [autostart, setAutostartState] = useState(false);

  // Clean tab.
  const [userScans, setUserScans] = useState<CategoryScan[] | null>(null);
  const [systemScans, setSystemScans] = useState<CategoryScan[] | null>(null);
  const [scanningKind, setScanningKind] = useState<"user" | "system" | null>(null);
  const [scanningCategories, setScanningCategories] = useState<string[]>([]);
  const [scanError, setScanError] = useState<AppError | null>(null);
  const [systemScanError, setSystemScanError] = useState<AppError | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rowStates, setRowStates] = useState<Record<string, RowState>>({});
  const [jobRunning, setJobRunning] = useState(false);
  const [jobError, setJobError] = useState<AppError | null>(null);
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
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [listenersReady, setListenersReady] = useState(false);

  const largeRef = useRef<LargeFilesHandle>(null);
  const startupRef = useRef<StartupHandle>(null);
  const tabsRef = useRef<HTMLElement>(null);
  const [tabIndicator, setTabIndicator] = useState<{ left: number; width: number } | null>(null);
  const toastSeqRef = useRef(0);
  const notesPresence = usePresence(notesOpen && Boolean(updater.state.notes));
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const autoScanStartedRef = useRef(false);
  const autoAppUpdatesRef = useRef(autoAppUpdates);
  const runUserScanRef = useRef<(manual: boolean) => Promise<void>>(async () => {});
  const backgroundHandlerRef = useRef<() => Promise<void>>(async () => {});
  const userScansRef = useRef<CategoryScan[] | null>(userScans);
  const systemScansRef = useRef<CategoryScan[] | null>(systemScans);
  const exclusionsRef = useRef<string[]>(exclusions);

  const pushToast = useCallback((tone: ToastTone, lines: string[]) => {
    const id = ++toastSeqRef.current;
    setToasts((previous) => [...previous.slice(-2), { id, tone, lines }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  useEffect(() => {
    autoAppUpdatesRef.current = autoAppUpdates;
  }, [autoAppUpdates]);
  useEffect(() => {
    userScansRef.current = userScans;
  }, [userScans]);
  useEffect(() => {
    systemScansRef.current = systemScans;
  }, [systemScans]);
  useEffect(() => {
    exclusionsRef.current = exclusions;
  }, [exclusions]);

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
  // category failed, the summary stays as a persistent warning banner instead.
  useEffect(() => {
    if (!cleanSummary || cleanSummary.freedBytes <= 0) {
      return;
    }
    if (cleanSummary.results.some((result) => result.status === "failed")) {
      return;
    }
    pushToast("ok", [
      t("clean.freedBanner", { size: formatBytes(cleanSummary.freedBytes, locale) }),
    ]);
    setCleanSummary(null);
  }, [cleanSummary, locale, pushToast, t]);

  // Backend events: scan progress, clean progress, results, log lines, tray and background ticks.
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
      const all = [
        unlistenScan,
        unlistenClean,
        unlistenLog,
        unlistenTray,
        unlistenBackground,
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
    if (!autoAppUpdates) {
      return;
    }
    const timer = window.setTimeout(() => {
      void checkForUpdates(false);
    }, STARTUP_UPDATE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [autoAppUpdates, checkForUpdates]);

  useEffect(() => {
    if (logOpen) {
      logEndRef.current?.scrollIntoView({ block: "end" });
    }
  }, [logs, logOpen]);

  // Keep the window-less Rust background worker, tray labels, tooltip and notifications in sync
  // with settings, exclusions and the UI language.
  useEffect(() => {
    void syncBackgroundPrefs({
      language: resolvedLanguage,
      autoScan,
      autoAppUpdates,
      backgroundChecks,
      backgroundIntervalHours,
      autoClean,
      autoCleanCategories,
      exclusions,
    }).catch(() => {});
  }, [
    resolvedLanguage,
    autoScan,
    autoAppUpdates,
    backgroundChecks,
    backgroundIntervalHours,
    autoClean,
    autoCleanCategories,
    exclusions,
  ]);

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
  const autoCleanAllowedIds = useMemo(
    () => resolveAutoCleanIds(autoCleanCategories),
    [autoCleanCategories],
  );

  // Slide the pill behind the active tab; the indicator width follows the label and count so
  // it stays aligned when the language or counters change.
  useLayoutEffect(() => {
    const nav = tabsRef.current;
    if (!nav) {
      return;
    }
    const measure = () => {
      const active = nav.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!active) {
        setTabIndicator(null);
        return;
      }
      const navRect = nav.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      const next = {
        left: activeRect.left - navRect.left - nav.clientLeft,
        width: activeRect.width,
      };
      setTabIndicator((previous) =>
        previous && previous.left === next.left && previous.width === next.width
          ? previous
          : next,
      );
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(nav);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [tab, i18n.language, selectableItems.length, userScans !== null]);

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
    }
    try {
      const scans = await scanUserJunk(exclusionsRef.current);
      setUserScans(scans);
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
    try {
      const scans = await scanSystemJunk(exclusionsRef.current);
      setSystemScans(scans);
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
        exclusions: exclusionsRef.current,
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
    }
  }

  /**
   * Background tick: measures user-level categories without elevation, notifies about junk when
   * the window is hidden and — when scheduled auto-clean is on — cleans the selected safe
   * user-level categories. System and advanced categories are never touched here.
   */
  async function handleBackgroundCheck() {
    if (scanningKind !== null || jobRunning || largeState.busy || startupBusy || confirmOpen) {
      return;
    }
    if (autoAppUpdatesRef.current) {
      void checkForUpdates(false);
    }
    setScanningKind("user");
    setScanningCategories([]);
    let scans: CategoryScan[];
    try {
      scans = await scanUserJunk(exclusionsRef.current);
    } catch {
      setScanningKind(null);
      setScanningCategories([]);
      return;
    }
    setUserScans(scans);
    setSelected((previous) => nextSelectionAfterUserScan(previous, scans, systemScansRef.current));
    setRowStates({});
    setCleanSummary(null);
    setScanningKind(null);
    setScanningCategories([]);

    const totalBytes = scans.reduce((sum, scan) => sum + scan.bytes, 0);
    void setTraySize(totalBytes).catch(() => {});

    // autoCleanAllowedIds already holds the user-level categories the user picked for
    // auto-clean (including the Recycle Bin only when opted in). System and advanced
    // categories are never part of this set.
    const ids = autoClean ? autoCleanIdsFor(scans, autoCleanAllowedIds) : [];
    if (ids.length > 0) {
      // Claim the job slot before any further await so a user action cannot slip in between.
      setJobRunning(true);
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
    if (totalBytes > 0 && hidden) {
      void notify(t("app.name"), t("notifications.junkFound", { size: formatBytes(totalBytes, locale) }));
    }
    if (ids.length === 0) {
      return;
    }
    try {
      const summary = await cleanJunk({
        userIds: ids,
        systemIds: [],
        exclusions: exclusionsRef.current,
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
        );
      }
    } catch (error) {
      setJobError(asAppError(error));
    } finally {
      setJobRunning(false);
    }
  }

  // Keep the long-lived event listeners pointing at the latest closures.
  useEffect(() => {
    runUserScanRef.current = runUserScan;
    backgroundHandlerRef.current = handleBackgroundCheck;
  });

  // Automatic user-level scan on startup (no UAC), or a pending tray "Scan for junk" request
  // made while no window existed. Runs once per window mount.
  useEffect(() => {
    if (!listenersReady || autoScanStartedRef.current) {
      return;
    }
    autoScanStartedRef.current = true;
    void (async () => {
      const forced = await takePendingCheck().catch(() => false);
      if (forced || autoScan) {
        void runUserScanRef.current(true);
      }
    })();
  }, [autoScan, listenersReady]);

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

  const onAutoScanChange = useCallback((enabled: boolean) => {
    setAutoScan(enabled);
    writeAutoScanSetting(enabled);
  }, []);

  const onAutoAppUpdatesChange = useCallback((enabled: boolean) => {
    setAutoAppUpdates(enabled);
    writeAutoAppUpdatesSetting(enabled);
  }, []);

  const onBackgroundChecksChange = useCallback((enabled: boolean) => {
    setBackgroundChecksState(enabled);
    writeBackgroundChecksSetting(enabled);
  }, []);

  const onBackgroundIntervalChange = useCallback((hours: number) => {
    setBackgroundIntervalHours(normalizeBackgroundInterval(hours));
    writeBackgroundIntervalHours(hours);
  }, []);

  const onAutoCleanChange = useCallback((enabled: boolean) => {
    setAutoClean(enabled);
    writeAutoCleanSetting(enabled);
  }, []);

  const onAutoCleanCategoriesChange = useCallback((ids: string[]) => {
    const next = resolveAutoCleanIds(ids);
    setAutoCleanCategories(next);
    writeAutoCleanCategories(next);
  }, []);

  const onAutostartChange = useCallback(
    (enabled: boolean) => {
      void setAutostart(enabled, startMinimized)
        .then(() => setAutostartState(enabled))
        .catch((error) => setJobError(asAppError(error)));
    },
    [startMinimized],
  );

  const onStartMinimizedChange = useCallback(
    (enabled: boolean) => {
      setStartMinimized(enabled);
      writeStartMinimizedSetting(enabled);
      if (autostart) {
        void setAutostart(true, enabled).catch((error) => setJobError(asAppError(error)));
      }
    },
    [autostart],
  );

  const onAddExclusion = useCallback((path: string) => {
    setExclusions((previous) => {
      if (previous.includes(path)) {
        return previous;
      }
      const next = [...previous, path];
      writeExclusions(next);
      return next;
    });
  }, []);

  const onRemoveExclusion = useCallback((path: string) => {
    setExclusions((previous) => {
      const next = previous.filter((item) => item !== path);
      writeExclusions(next);
      return next;
    });
  }, []);

  const onThresholdChange = useCallback((mb: number) => {
    const next = normalizeLargeThreshold(mb);
    setLargeThresholdMb(next);
    writeLargeThresholdMb(next);
  }, []);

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
      language: languageSetting,
      platform: typeof navigator !== "undefined" ? navigator.userAgent : "",
      logs,
    });
    try {
      await copyToClipboard(text);
      pushToast("ok", [t("log.copied")]);
    } catch (error) {
      setJobError(asAppError(error));
    }
  }, [appVersion, languageSetting, logs, pushToast, t]);

  const onOpen = useCallback((url: string) => {
    void openUrl(url).catch((error) => setJobError(asAppError(error)));
  }, []);

  const onLanguage = useCallback((value: string) => {
    const setting = normalizeLanguageSetting(value);
    setLanguageSetting(setting);
    applyLanguageSetting(setting);
  }, []);

  const onTheme = useCallback((value: ThemeSetting) => {
    setThemeSetting(value);
    applyThemeSetting(value, true);
  }, []);

  const onCloseSettings = useCallback(() => setSettingsOpen(false), []);

  const update = updater.state;
  const notifiedUpdateRef = useRef<string | null>(null);

  // Notify about a new Rinse version when the window is hidden in the tray.
  useEffect(() => {
    const version = update.version;
    if (update.status !== "available" || !version || notifiedUpdateRef.current === version) {
      return;
    }
    notifiedUpdateRef.current = version;
    void (async () => {
      if (!(await isWindowHidden())) {
        return;
      }
      void notify(t("app.name"), t("notifications.updaterAvailable", { version }));
    })();
  }, [update.status, update.version, t]);

  const showUpdateBanner =
    update.status === "available" ||
    update.status === "downloading" ||
    update.status === "installing" ||
    (update.status === "error" && update.manual === true);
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

  let primaryButton: ReactNode;
  if (tab === "clean") {
    primaryButton = (
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => void runUserScan(true)}
        disabled={anyBusy}
      >
        <svg
          className={scanningKind === "user" ? "btn-icon-spin" : undefined}
          viewBox="0 0 24 24"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
        {scanningKind === "user" ? t("actions.checking") : t("actions.check")}
      </button>
    );
  } else if (tab === "large") {
    primaryButton = (
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => largeRef.current?.startScan()}
        disabled={anyBusy}
      >
        {largeState.scanning ? (
          // A spinning magnifier looks odd: swap the icon for a plain spinner while searching.
          <span className="btn-spinner" aria-hidden="true" />
        ) : (
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        )}
        {largeState.scanning ? t("actions.finding") : t("actions.findFiles")}
      </button>
    );
  } else {
    primaryButton = (
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => startupRef.current?.refresh()}
        disabled={anyBusy}
      >
        <svg
          viewBox="0 0 24 24"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
        {t("actions.refresh")}
      </button>
    );
  }

  const failedCleanResults =
    cleanSummary?.results.filter((result) => result.status === "failed") ?? [];

  const bottomLinks = (
    <>
      <button
        type="button"
        className="bar-link"
        onClick={() => setLogOpen((open) => !open)}
        aria-expanded={logOpen}
        aria-controls={logOpen ? "log-panel" : undefined}
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M8 13h8" />
          <path d="M8 17h5" />
        </svg>
        {t("log.title")}
      </button>
      <button
        type="button"
        className="bar-link"
        onClick={() => void onCopyDiagnostics()}
        title={t("log.copyDiagnostics")}
        aria-label={t("log.copyDiagnostics")}
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
        </svg>
        {t("actions.diagnostics")}
      </button>
    </>
  );

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <div className="brand-icon" aria-hidden="true">
            <LogoMark width={26} height={23} />
          </div>
          <div>
            <h1>{t("app.name")}</h1>
            <p>{t("app.tagline")}</p>
          </div>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={() => setHistoryOpen(true)}
            aria-label={t("history.open")}
            title={t("history.open")}
            aria-haspopup="dialog"
          >
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={() => setSettingsOpen(true)}
            aria-label={t("settings.open")}
            title={t("settings.open")}
            aria-haspopup="dialog"
          >
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          {primaryButton}
        </div>
      </header>

      <div className="banners">
        {showUpdateBanner ? (
          <div
            className={`banner ${update.status === "error" ? "banner-warn" : "banner-info"}`}
            role="status"
          >
            <div className="banner-text">
              {update.status === "available" ? (
                <strong>{t("updater.available", { version: update.version ?? "" })}</strong>
              ) : null}
              {update.status === "downloading" ? (
                <span>
                  {typeof update.percent === "number"
                    ? t("updater.downloading", {
                        version: update.version ?? "",
                        percent: update.percent,
                      })
                    : t("updater.downloadingIndeterminate", { version: update.version ?? "" })}
                </span>
              ) : null}
              {update.status === "installing" ? <span>{t("updater.installing")}</span> : null}
              {update.status === "error" ? <span>{t("updater.checkFailed")}</span> : null}
            </div>
            <div className="banner-actions">
              {update.status === "available" ? (
                <>
                  {update.notes ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setNotesOpen(true)}
                    >
                      {t("updater.whatsNew")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void updater.installUpdate()}
                  >
                    {t("actions.installAndRestart")}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={updater.dismiss}>
                    {t("actions.later")}
                  </button>
                </>
              ) : null}
              {update.status === "error" ? (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => onOpen(`${REPO_URL}/releases`)}
                  >
                    {t("actions.openReleases")}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={updater.dismiss}>
                    {t("actions.later")}
                  </button>
                </>
              ) : null}
              {update.status === "downloading" && typeof update.percent === "number" ? (
                <div className="bar banner-bar">
                  <div className="bar-fill" style={{ width: `${update.percent}%` }} />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {scanError ? (
          <div className="banner banner-bad" role="alert">
            <div className="banner-text">
              <ErrorText error={scanError} showDetail />
            </div>
            <DismissButton onClick={() => setScanError(null)} />
          </div>
        ) : null}

        {systemScanError ? (
          <div className="banner banner-bad" role="alert">
            <div className="banner-text">
              <ErrorText error={systemScanError} showDetail />
            </div>
            <DismissButton onClick={() => setSystemScanError(null)} />
          </div>
        ) : null}

        {jobError ? (
          <div className="banner banner-bad" role="alert">
            <div className="banner-text">
              <ErrorText error={jobError} showDetail />
            </div>
            <DismissButton onClick={() => setJobError(null)} />
          </div>
        ) : null}

        {cleanSummary && failedCleanResults.length > 0 ? (
          <div className="banner banner-warn" role="alert">
            <div className="banner-text">
              {cleanSummary.freedBytes > 0 ? (
                <span>{t("clean.freedBanner", { size: formatBytes(cleanSummary.freedBytes, locale) })}</span>
              ) : null}
              <ul className="failure-list">
                {failedCleanResults.map((result) => (
                  <li key={result.id}>
                    <strong>{t(`categories.${result.id}.name`)}</strong>
                    {result.error ? (
                      <>
                        {" "}
                        <ErrorText error={result.error} showDetail />
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
            <DismissButton onClick={() => setCleanSummary(null)} />
          </div>
        ) : null}
      </div>

      <div className="tabsbar">
        <nav className="tabs" role="tablist" aria-label={t("app.name")} ref={tabsRef}>
          {tabIndicator && tabIndicator.width > 0 ? (
            <span
              className="tab-indicator"
              aria-hidden="true"
              style={{
                width: tabIndicator.width,
                transform: `translateX(${tabIndicator.left}px)`,
              }}
            />
          ) : null}
          <button
            type="button"
            role="tab"
            id="tab-clean"
            aria-selected={tab === "clean"}
            aria-controls="items-panel"
            className={tab === "clean" ? "tab tab-active" : "tab"}
            onClick={() => setTab("clean")}
          >
            {t("tabs.clean")}
            {userScans !== null ? (
              <span className="tab-count" key={selectableItems.length}>
                {selectableItems.length}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            id="tab-large"
            aria-selected={tab === "large"}
            aria-controls="items-panel"
            className={tab === "large" ? "tab tab-active" : "tab"}
            onClick={() => setTab("large")}
          >
            {t("tabs.large")}
          </button>
          <button
            type="button"
            role="tab"
            id="tab-startup"
            aria-selected={tab === "startup"}
            aria-controls="items-panel"
            className={tab === "startup" ? "tab tab-active" : "tab"}
            onClick={() => setTab("startup")}
          >
            {t("tabs.startup")}
          </button>
        </nav>
      </div>

      <main
        className="content"
        id="items-panel"
        role="tabpanel"
        aria-labelledby={
          tab === "clean" ? "tab-clean" : tab === "large" ? "tab-large" : "tab-startup"
        }
      >
        <div className="tabpanel" hidden={tab !== "clean"}>
          <div className="tabpanel-scroll">
            {userScanningFirstTime ? (
              <div className="state-card">
                <div className="spinner" aria-hidden="true" />
                <div className="state-title">{t("clean.scanning")}</div>
                <ul className="scanning-list">
                  {scanningCategories.map((id) => (
                    <li key={id}>
                      {t("clean.scanningCategory", { category: t(`categories.${id}.name`) })}
                    </li>
                  ))}
                </ul>
              </div>
            ) : !userScans ? (
              <div className="state-card">
                <div className="state-icon" aria-hidden="true">
                  ✦
                </div>
                <div className="state-title">{t("clean.beforeTitle")}</div>
                <p className="state-hint">{t("clean.beforeHint")}</p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void runUserScan(true)}
                  disabled={anyBusy}
                >
                  {t("actions.check")}
                </button>
              </div>
            ) : allClean ? (
              <div className="state-card">
                <div className="state-icon state-icon-good" aria-hidden="true">
                  ✓
                </div>
                <div className="state-title">{t("clean.cleanTitle")}</div>
                <p className="state-hint">{t("clean.cleanHint")}</p>
              </div>
            ) : (
              <CleanTable
                userScans={userScans}
                systemScans={systemScans}
                scanningKind={scanningKind}
                scanningCategories={scanningCategories}
                selected={selected}
                rowStates={rowStates}
                busy={anyBusy || confirmOpen}
                onToggle={toggle}
                onToggleMany={toggleMany}
                onScanSystem={() => void runSystemScan()}
              />
            )}
          </div>

          <div className="actionbar">
            <div className="actionbar-left">
              <div className="actionbar-info">
                {userScans !== null ? (
                  <span>
                    {t("clean.foundSummary", {
                      count: formatCount(selectableItems.length, locale),
                      size: formatBytes(selectableBytes, locale),
                    })}
                  </span>
                ) : null}
                {selectedItems.length > 0 ? (
                  <span className="selected-count" key={`${selectedItems.length}:${selectedBytes}`}>
                    {t("clean.selectedSummary", {
                      count: formatCount(selectedItems.length, locale),
                      size: formatBytes(selectedBytes, locale),
                    })}
                  </span>
                ) : null}
              </div>
              <div className="actionbar-links">{bottomLinks}</div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setConfirmOpen(true)}
              disabled={selectedItems.length === 0 || anyBusy}
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 7h16" />
                <path d="M9 7V4h6v3" />
                <path d="M6 7l1 13h10l1-13" />
              </svg>
              {jobRunning
                ? t("actions.cleaning")
                : selectedItems.length > 0
                  ? t("actions.cleanCount", { count: formatCount(selectedItems.length, locale) })
                  : t("actions.clean")}
            </button>
          </div>
        </div>

        <div className="tabpanel" hidden={tab !== "large"}>
          <LargeFilesTab
            ref={largeRef}
            thresholdMb={largeThresholdMb}
            exclusions={exclusions}
            busy={busy}
            onThresholdChange={onThresholdChange}
            onBusyChange={onLargeBusyChange}
            links={bottomLinks}
            onToast={pushToast}
          />
        </div>

        <div className="tabpanel" hidden={tab !== "startup"}>
          <StartupTab
            ref={startupRef}
            busy={busy}
            onBusyChange={onStartupBusyChange}
            links={bottomLinks}
          />
        </div>
      </main>

      {logOpen ? (
        <section className="logdrawer" aria-label={t("log.title")}>
          <div className="logdrawer-head">
            <span className="logdrawer-title">
              {t("log.title")}
              {logs.length > 0 ? ` (${logs.length})` : ""}
            </span>
            <div className="logdrawer-actions">
              <button type="button" className="link-btn" onClick={onOpenLogsFolder}>
                {t("log.openFolder")}
              </button>
            </div>
          </div>
          <div className="logpanel" id="log-panel" role="log" aria-live="polite">
            {logs.length === 0 ? (
              <div className="muted">{t("log.empty")}</div>
            ) : (
              logs.map((line, index) => (
                <div className="logline" key={`${index}-${line.slice(0, 16)}`}>
                  {line}
                </div>
              ))
            )}
            <div ref={logEndRef} />
          </div>
        </section>
      ) : null}

      <div className="bottombar">
        <footer className="footer">
          <div className="footer-left">
            <span className="footer-version">
              {appVersion ? t("footer.version", { version: appVersion }) : ""}
            </span>
            <button type="button" className="link-btn" onClick={() => setAboutOpen(true)}>
              {t("footer.about")}
            </button>
          </div>
          <div className="footer-right">
            <button
              type="button"
              className="link-btn"
              onClick={() => void updater.checkForUpdates(true)}
              disabled={updateBusy}
            >
              {update.status === "checking" ? t("updater.checking") : t("footer.checkAppUpdates")}
            </button>
          </div>
        </footer>
      </div>

      <SettingsDialog
        open={settingsOpen}
        theme={themeSetting}
        language={languageSetting}
        autoScan={autoScan}
        autoAppUpdates={autoAppUpdates}
        backgroundChecks={backgroundChecks}
        backgroundIntervalHours={backgroundIntervalHours}
        autoClean={autoClean}
        autoCleanCategories={autoCleanCategories}
        autostart={autostart}
        startMinimized={startMinimized}
        exclusions={exclusions}
        onThemeChange={onTheme}
        onLanguageChange={onLanguage}
        onAutoScanChange={onAutoScanChange}
        onAutoAppUpdatesChange={onAutoAppUpdatesChange}
        onBackgroundChecksChange={onBackgroundChecksChange}
        onBackgroundIntervalChange={onBackgroundIntervalChange}
        onAutoCleanChange={onAutoCleanChange}
        onAutoCleanCategoriesChange={onAutoCleanCategoriesChange}
        onAutostartChange={onAutostartChange}
        onStartMinimizedChange={onStartMinimizedChange}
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
