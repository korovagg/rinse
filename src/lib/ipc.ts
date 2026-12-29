// Typed wrappers around Tauri commands and events. Rust never sends user-facing prose:
// errors are `{ code, params?, detail? }` and are translated by the frontend.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface AppError {
  code: string;
  params?: Record<string, string>;
  detail?: string;
}

export type CategoryGroup = "user" | "system" | "advanced";

/** Result of measuring one cleanup category. */
export interface CategoryScan {
  id: string;
  group: CategoryGroup;
  requiresAdmin: boolean;
  defaultChecked: boolean;
  autoClean: boolean;
  bytes: number;
  files: number;
  error?: AppError | null;
}

/** Result of a category scan; `categories` holds whatever was measured before cancellation. */
export interface ScanOutcome {
  categories: CategoryScan[];
  cancelled: boolean;
}

export type CleanStatus = "done" | "partial" | "failed" | "skipped" | "cancelled";

export interface CategoryCleanResult {
  id: string;
  status: CleanStatus;
  freedBytes: number;
  deletedFiles: number;
  skippedFiles: number;
  error?: AppError | null;
}

export interface CleanSummary {
  results: CategoryCleanResult[];
  freedBytes: number;
  cancelled?: boolean;
}

export type ScanState = "started" | "finished" | "failed";

export interface ScanProgress {
  category: string;
  state: ScanState;
  error?: AppError | null;
}

export type CleanPhase = "queued" | "cleaning" | "done" | "failed" | "skipped" | "cancelled";

export interface CleanProgress {
  id: string;
  phase: CleanPhase;
  freedBytes?: number | null;
  deletedFiles?: number | null;
  skippedFiles?: number | null;
  error?: AppError | null;
}

/** Per-row state assembled from clean-progress events and the clean summary. */
export interface RowState {
  phase?: CleanPhase;
  error?: AppError | null;
  result?: CategoryCleanResult;
}

export type HistoryKind = "clean" | "auto_clean" | "large_files";

export interface HistoryCategory {
  id: string;
  freedBytes: number;
  deletedFiles: number;
}

export interface HistoryEntry {
  timestamp: string;
  kind: HistoryKind;
  bytes: number;
  categories: HistoryCategory[];
  files?: number | null;
  cancelled?: boolean;
}

export interface LargeFile {
  path: string;
  sizeBytes: number;
  modified?: string | null;
}

export interface LargeScanResult {
  files: LargeFile[];
  totalFound: number;
  totalBytes: number;
  scannedFiles: number;
  truncated: boolean;
}

export interface LargeScanProgress {
  scannedFiles: number;
  found: number;
  currentDir: string;
}

export interface LargeDeleteFailure {
  path: string;
  error: AppError;
}

export interface LargeDeleteSummary {
  moved: LargeFile[];
  failed: LargeDeleteFailure[];
  movedBytes: number;
}

export type StartupSource =
  | "hkcu_run"
  | "hklm_run"
  | "hkcu_run32"
  | "hklm_run32"
  | "user_startup_folder"
  | "machine_startup_folder";

export interface StartupEntry {
  source: StartupSource;
  name: string;
  command: string;
  enabled: boolean;
  executable?: string | null;
}

export function isMachineStartupSource(source: StartupSource): boolean {
  return source === "hklm_run" || source === "hklm_run32" || source === "machine_startup_folder";
}

export const EVENTS = {
  scanProgress: "scan-progress",
  cleanProgress: "clean-progress",
  largeScanProgress: "large-scan-progress",
  logLine: "log-line",
  trayScan: "tray-scan",
  backgroundCheck: "background-check",
  notificationAction: "notification-action",
} as const;

export function scanUserJunk(exclusions: string[]): Promise<ScanOutcome> {
  return invoke<ScanOutcome>("scan_user_junk", { exclusions });
}

export function scanSystemJunk(exclusions: string[]): Promise<ScanOutcome> {
  return invoke<ScanOutcome>("scan_system_junk", { exclusions });
}

export function cancelScan(): Promise<void> {
  return invoke<void>("cancel_scan");
}

export function cancelClean(): Promise<void> {
  return invoke<void>("cancel_clean");
}

export function cleanJunk(args: {
  userIds: string[];
  systemIds: string[];
  exclusions: string[];
  auto?: boolean;
}): Promise<CleanSummary> {
  return invoke<CleanSummary>("clean_junk", {
    userIds: args.userIds,
    systemIds: args.systemIds,
    exclusions: args.exclusions,
    auto: args.auto ?? false,
  });
}

export function scanLargeFiles(minSizeMb: number, exclusions: string[]): Promise<LargeScanResult> {
  return invoke<LargeScanResult>("scan_large_files", { minSizeMb, exclusions });
}

export function cancelLargeScan(): Promise<void> {
  return invoke<void>("cancel_large_scan");
}

export function deleteLargeFiles(
  paths: string[],
  exclusions: string[],
): Promise<LargeDeleteSummary> {
  return invoke<LargeDeleteSummary>("delete_large_files", { paths, exclusions });
}

export function revealPath(path: string): Promise<void> {
  return invoke<void>("reveal_path", { path });
}

export function listStartup(): Promise<StartupEntry[]> {
  return invoke<StartupEntry[]>("list_startup");
}

export function setStartupEnabled(
  source: StartupSource,
  name: string,
  enabled: boolean,
): Promise<void> {
  return invoke<void>("set_startup_enabled", { source, name, enabled });
}

export function getHistory(): Promise<HistoryEntry[]> {
  return invoke<HistoryEntry[]>("get_history");
}

export function openDataFolder(folder: "logs"): Promise<void> {
  return invoke<void>("open_data_folder", { folder });
}

export function copyToClipboard(text: string): Promise<void> {
  return invoke<void>("copy_to_clipboard", { text });
}

export function openUrl(url: string): Promise<void> {
  return invoke<void>("open_url", { url });
}

export function notifyJunk(bytes: number): Promise<boolean> {
  return invoke<boolean>("notify_junk", { bytes });
}

export function takePendingNotificationAction(): Promise<string | null> {
  return invoke<string | null>("take_pending_notification_action");
}

export function setTraySize(bytes: number): Promise<void> {
  return invoke<void>("set_tray_size", { bytes });
}

export function takePendingCheck(): Promise<boolean> {
  return invoke<boolean>("take_pending_check");
}

export function getLastScan(): Promise<CategoryScan[] | null> {
  return invoke<CategoryScan[] | null>("get_last_scan");
}

export function getAutostart(): Promise<boolean> {
  return invoke<boolean>("get_autostart");
}

export function setAutostart(enabled: boolean, minimized: boolean): Promise<void> {
  return invoke<void>("set_autostart", { enabled, minimized });
}

export function onEvent<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(event, (message) => handler(message.payload));
}
