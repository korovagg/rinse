// Browser mock of the Tauri IPC bridge used by the Playwright UI tests. It replaces
// `window.__TAURI_INTERNALS__` so the real React app runs against a controllable fake backend.

export interface MockTauriOptions {
  settings?: Record<string, unknown>;
  lastScan?: Array<Record<string, unknown>> | null;
  pendingNotificationAction?: string | null;
  windowVisible?: boolean;
  startupEntries?: Array<Record<string, unknown>>;
  history?: Array<Record<string, unknown>>;
  updater?: { version: string; body: string } | null;
  /** Entries written to localStorage before the app boots (tests the legacy settings migration). */
  legacyLocalStorage?: Record<string, string>;
}

export interface MockTauriApi {
  calls: Array<{ cmd: string; args: Record<string, unknown> }>;
  emit: (event: string, payload: unknown) => void;
  completeUserScan: (outcome: unknown) => void;
  failUserScan: (error: unknown) => void;
  completeSystemScan: (outcome: unknown) => void;
  failSystemScan: (error: unknown) => void;
  completeClean: (summary: unknown) => void;
  failClean: (error: unknown) => void;
  completeLargeScan: (result: unknown) => void;
  failLargeScan: (error: unknown) => void;
  completeDelete: (summary: unknown) => void;
  failDelete: (error: unknown) => void;
  setSettings: (settings: Record<string, unknown>) => void;
  pendingNotification?: string | null;
  settings: Record<string, unknown>;
}

export function mockTauri(options: MockTauriOptions = {}): void {
  if (options.legacyLocalStorage) {
    for (const [key, value] of Object.entries(options.legacyLocalStorage)) {
      window.localStorage.setItem(key, value);
    }
  }
  const defaultSettings: Record<string, unknown> = {
    language: "en",
    theme: "light",
    autoScan: false,
    autoAppUpdates: false,
    backgroundChecks: true,
    backgroundIntervalHours: 3,
    startMinimized: true,
    autoClean: false,
    autoCleanCategories: [
      "user_temp",
      "browser_cache",
      "app_cache",
      "error_reports",
      "crash_dumps",
      "gpu_cache",
      "inet_cache",
    ],
    exclusions: [],
    largeFileThresholdMb: 100,
  };
  const settings = { ...defaultSettings, ...(options.settings ?? {}) };
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const callbacks = new Map<number, (payload: unknown) => void>();
  let nextCallback = 1;
  let nextEventId = 1;
  const listeners = new Map<string, Array<{ eventId: number; handlerId: number }>>();
  const pending: {
    userScan?: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
    systemScan?: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
    clean?: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
    largeScan?: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
    deleteFiles?: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
  } = {};

  const api: MockTauriApi = {
    calls,
    settings,
    pendingNotification: options.pendingNotificationAction ?? null,
    emit(event, payload) {
      for (const listener of listeners.get(event) ?? []) {
        const callback = callbacks.get(listener.handlerId);
        callback?.({ event, id: listener.eventId, payload });
      }
    },
    completeUserScan(outcome) {
      pending.userScan?.resolve(outcome);
      pending.userScan = undefined;
    },
    failUserScan(error) {
      pending.userScan?.reject(error);
      pending.userScan = undefined;
    },
    completeSystemScan(outcome) {
      pending.systemScan?.resolve(outcome);
      pending.systemScan = undefined;
    },
    failSystemScan(error) {
      pending.systemScan?.reject(error);
      pending.systemScan = undefined;
    },
    completeClean(summary) {
      pending.clean?.resolve(summary);
      pending.clean = undefined;
    },
    failClean(error) {
      pending.clean?.reject(error);
      pending.clean = undefined;
    },
    completeLargeScan(result) {
      pending.largeScan?.resolve(result);
      pending.largeScan = undefined;
    },
    failLargeScan(error) {
      pending.largeScan?.reject(error);
      pending.largeScan = undefined;
    },
    completeDelete(summary) {
      pending.deleteFiles?.resolve(summary);
      pending.deleteFiles = undefined;
    },
    failDelete(error) {
      pending.deleteFiles?.reject(error);
      pending.deleteFiles = undefined;
    },
    setSettings(next) {
      Object.assign(settings, next);
    },
  };
  (window as unknown as { __mockTauri: MockTauriApi }).__mockTauri = api;

  const updaterMetadata = options.updater
    ? {
        rid: 1,
        currentVersion: "0.2.0",
        version: options.updater.version,
        date: "2026-12-29",
        body: options.updater.body,
        rawJson: {},
      }
    : null;

  const invoke = async (cmd: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "get_settings":
        return { ...settings };
      case "save_settings":
        Object.assign(settings, args.settings as Record<string, unknown>);
        return { ...settings };
      case "get_last_scan":
        return options.lastScan ?? null;
      case "take_pending_check":
        return false;
      case "take_pending_notification_action": {
        const action = api.pendingNotification ?? null;
        api.pendingNotification = null;
        return action;
      }
      case "get_autostart":
        return false;
      case "set_autostart":
      case "set_tray_size":
      case "notify_junk":
      case "cancel_scan":
      case "cancel_clean":
      case "cancel_large_scan":
      case "copy_to_clipboard":
      case "open_url":
      case "open_data_folder":
      case "reveal_path":
      case "set_startup_enabled":
        return null;
      case "list_startup":
        return options.startupEntries ?? [];
      case "get_history":
        return options.history ?? [];
      case "scan_user_junk":
        return new Promise((resolve, reject) => {
          pending.userScan = { resolve, reject };
        });
      case "scan_system_junk":
        return new Promise((resolve, reject) => {
          pending.systemScan = { resolve, reject };
        });
      case "clean_junk":
        return new Promise((resolve, reject) => {
          pending.clean = { resolve, reject };
        });
      case "scan_large_files":
        return new Promise((resolve, reject) => {
          pending.largeScan = { resolve, reject };
        });
      case "delete_large_files":
        return new Promise((resolve, reject) => {
          pending.deleteFiles = { resolve, reject };
        });
      case "plugin:app|version":
        return "0.2.0";
      case "plugin:updater|check":
        return updaterMetadata;
      case "plugin:notification|is_permission_granted":
        return true;
      case "plugin:notification|request_permission":
        return "granted";
      case "plugin:notification|notify":
        return null;
      case "plugin:dialog|open":
        return null;
      case "plugin:event|listen": {
        const event = args.event as string;
        const handlerId = args.handler as number;
        const eventId = nextEventId++;
        const list = listeners.get(event) ?? [];
        list.push({ eventId, handlerId });
        listeners.set(event, list);
        return eventId;
      }
      case "plugin:event|unlisten": {
        const event = args.event as string;
        const eventId = args.eventId as number;
        const list = (listeners.get(event) ?? []).filter((item) => item.eventId !== eventId);
        listeners.set(event, list);
        return null;
      }
      case "plugin:window|is_visible":
        return options.windowVisible ?? true;
      case "plugin:window|is_minimized":
        return false;
      case "plugin:window|is_focused":
        return true;
      default:
        return null;
    }
  };

  (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event: string, eventId: number) {
      const list = (listeners.get(event) ?? []).filter((item) => item.eventId !== eventId);
      listeners.set(event, list);
    },
  };

  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
    invoke,
    transformCallback(callback: (payload: unknown) => void, _once = false) {
      const id = nextCallback++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
  };
}
