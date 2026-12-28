// Self-update logic on top of the Tauri updater plugin: checks the GitHub release endpoint,
// lets the user confirm installation, then downloads, verifies (minisign, inside the plugin),
// installs and relaunches. Never installs silently.

import { useCallback, useRef, useState } from "react";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "installing"
  | "upToDate"
  | "error";

export interface AppUpdateState {
  status: AppUpdateStatus;
  version?: string;
  notes?: string;
  percent?: number | null;
  /** True when the user pressed "Check for app updates" (errors and "up to date" are shown). */
  manual?: boolean;
}

export interface AppUpdater {
  state: AppUpdateState;
  checkForUpdates: (manual: boolean) => Promise<void>;
  installUpdate: () => Promise<void>;
  dismiss: () => void;
}

export function useAppUpdater(): AppUpdater {
  const [state, setState] = useState<AppUpdateState>({ status: "idle" });
  const updateRef = useRef<Update | null>(null);
  const busyRef = useRef(false);

  const checkForUpdates = useCallback(async (manual: boolean) => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setState({ status: "checking", manual });
    try {
      const update = await check();
      if (!update) {
        updateRef.current = null;
        setState({ status: "upToDate", manual });
        return;
      }
      updateRef.current = update;
      setState({
        status: "available",
        version: update.version,
        notes: update.body ?? undefined,
        manual,
      });
    } catch {
      updateRef.current = null;
      setState({ status: "error", manual });
    } finally {
      busyRef.current = false;
    }
  }, []);

  const installUpdate = useCallback(async () => {
    const update = updateRef.current;
    if (!update || busyRef.current) {
      return;
    }
    busyRef.current = true;
    const version = update.version;
    setState({ status: "downloading", version, percent: null, manual: true });
    let total: number | null = null;
    let downloaded = 0;
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          downloaded = 0;
          setState({ status: "downloading", version, percent: total ? 0 : null, manual: true });
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (total && total > 0) {
            const percent = Math.min(100, Math.round((downloaded / total) * 100));
            setState({ status: "downloading", version, percent, manual: true });
          }
        } else if (event.event === "Finished") {
          setState({ status: "installing", version, percent: 100, manual: true });
        }
      });
      await relaunch();
    } catch {
      setState({ status: "error", version, manual: true });
    } finally {
      busyRef.current = false;
    }
  }, []);

  const dismiss = useCallback(() => {
    setState({ status: "idle" });
  }, []);

  return { state, checkForUpdates, installUpdate, dismiss };
}
