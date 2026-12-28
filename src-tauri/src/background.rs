//! Background cleanup checks without a WebView2 window.
//!
//! When the window is closed to the tray it is destroyed, so periodic checks run in Rust: they
//! scan the same user-level categories as the UI, update the tray tooltip, send Windows
//! notifications, optionally run the scheduled auto-clean and cache the last scan result so the
//! recreated window can show it immediately.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use rinse_core::clean;
use rinse_core::errors::AppError;
use rinse_core::model::{CategoryGroup, CategoryScan, CleanStatus, CleanSummary};
use rinse_core::state::AppState;
use rinse_core::{categories, exclusions, paths, scan};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::Notify;

use crate::commands;
use crate::tray::{self, BackgroundChecks, EVENT_BACKGROUND_CHECK};

const PREFS_FILE: &str = "background.json";
const BACKGROUND_INTERVAL_OPTIONS: [u32; 5] = [1, 3, 6, 12, 24];
const DEFAULT_BACKGROUND_INTERVAL_HOURS: u32 = 3;
const STARTUP_UPDATE_DELAY_SECS: u64 = 5;

fn default_auto_clean_categories() -> Vec<String> {
    categories::default_auto_clean_ids()
        .into_iter()
        .map(str::to_string)
        .collect()
}

/// Preferences persisted next to the logs/history so tray-only and background mode know them
/// before the first window is created (after an update, on start minimized and between checks).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackgroundPrefs {
    pub language: String,
    pub auto_scan: bool,
    pub auto_app_updates: bool,
    pub background_checks: bool,
    pub background_interval_hours: u32,
    pub auto_clean: bool,
    pub auto_clean_categories: Vec<String>,
    pub exclusions: Vec<String>,
}

impl Default for BackgroundPrefs {
    fn default() -> Self {
        Self {
            language: system_language(),
            auto_scan: true,
            auto_app_updates: true,
            background_checks: true,
            background_interval_hours: DEFAULT_BACKGROUND_INTERVAL_HOURS,
            auto_clean: false,
            auto_clean_categories: default_auto_clean_categories(),
            exclusions: Vec::new(),
        }
    }
}

impl BackgroundPrefs {
    fn normalized(mut self) -> Self {
        self.language = if self.language.trim().eq_ignore_ascii_case("ru") {
            "ru".to_string()
        } else {
            "en".to_string()
        };
        if !BACKGROUND_INTERVAL_OPTIONS.contains(&self.background_interval_hours) {
            self.background_interval_hours = DEFAULT_BACKGROUND_INTERVAL_HOURS;
        }
        let auto_clean_categories = {
            let wanted: HashSet<&str> = self
                .auto_clean_categories
                .iter()
                .map(String::as_str)
                .collect();
            categories::user_categories()
                .filter(|category| wanted.contains(category.id))
                .map(|category| category.id.to_string())
                .collect()
        };
        self.auto_clean_categories = auto_clean_categories;
        self.exclusions = exclusions::sanitize_exclusions(&self.exclusions);
        self
    }
}

pub struct BackgroundState {
    prefs: Mutex<BackgroundPrefs>,
    last_scan: Mutex<Option<Vec<CategoryScan>>>,
    last_bytes: Mutex<Option<u64>>,
    pending_check: AtomicBool,
    background_running: AtomicBool,
    background_done: Notify,
    notified_update_version: Mutex<Option<String>>,
    deferred_close: AtomicBool,
}

impl BackgroundState {
    pub fn new(prefs: BackgroundPrefs) -> Self {
        Self {
            prefs: Mutex::new(prefs),
            last_scan: Mutex::new(None),
            last_bytes: Mutex::new(None),
            pending_check: AtomicBool::new(false),
            background_running: AtomicBool::new(false),
            background_done: Notify::new(),
            notified_update_version: Mutex::new(None),
            deferred_close: AtomicBool::new(false),
        }
    }

    pub fn prefs(&self) -> BackgroundPrefs {
        lock(&self.prefs).clone()
    }

    pub fn replace_prefs(&self, prefs: BackgroundPrefs) {
        *lock(&self.prefs) = prefs;
    }

    pub fn last_bytes(&self) -> Option<u64> {
        *lock(&self.last_bytes)
    }

    pub fn set_last_bytes(&self, bytes: u64) {
        *lock(&self.last_bytes) = Some(bytes);
    }

    pub fn set_last_scan(&self, scan: Vec<CategoryScan>) {
        *lock(&self.last_scan) = Some(scan);
    }

    pub fn last_scan(&self) -> Option<Vec<CategoryScan>> {
        lock(&self.last_scan).clone()
    }

    /// Keeps the cached scan in sync after a clean so a recreated window does not show stale
    /// categories that were already emptied.
    pub fn apply_clean_to_cache(&self, summary: &CleanSummary) {
        let mut guard = lock(&self.last_scan);
        let Some(scans) = guard.as_mut() else {
            return;
        };
        for scan in scans.iter_mut() {
            if summary.results.iter().any(|result| {
                result.id == scan.id
                    && matches!(result.status, CleanStatus::Done | CleanStatus::Partial)
            }) {
                scan.bytes = 0;
                scan.files = 0;
            }
        }
    }

    pub fn request_pending_check(&self) {
        self.pending_check.store(true, Ordering::SeqCst);
    }

    pub fn take_pending_check(&self) -> bool {
        self.pending_check.swap(false, Ordering::SeqCst)
    }

    /// Waits for an in-flight background scan/auto-clean tick to finish so a user-triggered
    /// command never fails with "already running" just because a scheduled check was in progress.
    pub async fn wait_for_background_tick(&self) {
        while self.background_running.load(Ordering::SeqCst) {
            self.background_done.notified().await;
        }
    }

    fn mark_updater_notified(&self, version: &str) -> bool {
        let mut notified = lock(&self.notified_update_version);
        if notified.as_deref() == Some(version) {
            return false;
        }
        *notified = Some(version.to_string());
        true
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct BackgroundWorkGuard<'a>(&'a BackgroundState);

impl Drop for BackgroundWorkGuard<'_> {
    fn drop(&mut self) {
        self.0.background_running.store(false, Ordering::SeqCst);
        self.0.background_done.notify_one();
    }
}

fn try_begin_background_work(state: &BackgroundState) -> Option<BackgroundWorkGuard<'_>> {
    if state.background_running.swap(true, Ordering::SeqCst) {
        return None;
    }
    Some(BackgroundWorkGuard(state))
}

fn system_language() -> String {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Globalization::GetUserDefaultLocaleName;
        let mut buffer = [0u16; 85];
        let length = unsafe { GetUserDefaultLocaleName(&mut buffer) };
        if length > 1 {
            let tag = String::from_utf16_lossy(&buffer[..(length as usize - 1)]).to_lowercase();
            if tag == "ru" || tag.starts_with("ru-") {
                return "ru".to_string();
            }
        }
    }
    "en".to_string()
}

pub fn prefs_path() -> PathBuf {
    paths::data_dir().join(PREFS_FILE)
}

pub fn load_prefs() -> BackgroundPrefs {
    let path = prefs_path();
    let prefs = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<BackgroundPrefs>(&raw).ok())
        .unwrap_or_default();
    prefs.normalized()
}

fn save_prefs(prefs: &BackgroundPrefs) {
    let path = prefs_path();
    if let Some(parent) = path.parent() {
        if let Err(error) = fs::create_dir_all(parent) {
            tracing::warn!("cannot create data directory {}: {error}", parent.display());
            return;
        }
    }
    match serde_json::to_string_pretty(prefs) {
        Ok(json) => {
            if let Err(error) = fs::write(&path, json) {
                tracing::warn!(
                    "cannot save background preferences to {}: {error}",
                    path.display()
                );
            }
        }
        Err(error) => tracing::warn!("cannot serialize background preferences: {error}"),
    }
}

fn is_russian(language: &str) -> bool {
    language.eq_ignore_ascii_case("ru")
}

pub fn tray_labels(language: &str) -> (&'static str, &'static str, &'static str) {
    if is_russian(language) {
        ("Открыть Rinse", "Проверить мусор", "Выход из Rinse")
    } else {
        ("Open Rinse", "Scan for junk", "Quit Rinse")
    }
}

/// Formats a byte count like the frontend `formatBytes`: binary units, no decimals for bytes and
/// up to two trimmed decimals for larger units; Russian uses a decimal comma.
pub fn format_bytes(bytes: u64, language: &str) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0usize;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        return format!("{bytes} B");
    }
    let formatted = format!("{value:.2}");
    let trimmed = formatted.trim_end_matches('0').trim_end_matches('.');
    let number = if is_russian(language) {
        trimmed.replace('.', ",")
    } else {
        trimmed.to_string()
    };
    format!("{number} {}", UNITS[unit])
}

pub fn tooltip_text(language: &str, bytes: Option<u64>) -> String {
    match (is_russian(language), bytes) {
        (_, None) => "Rinse".to_string(),
        (true, Some(0)) => "Rinse — чисто".to_string(),
        (true, Some(bytes)) => format!("Rinse — найдено: {}", format_bytes(bytes, language)),
        (false, Some(0)) => "Rinse — nothing to clean".to_string(),
        (false, Some(bytes)) => format!("Rinse — found: {}", format_bytes(bytes, language)),
    }
}

pub fn junk_found_text(language: &str, bytes: u64) -> String {
    if is_russian(language) {
        format!("Найдено мусора: {}", format_bytes(bytes, language))
    } else {
        format!("Found {} of junk", format_bytes(bytes, language))
    }
}

pub fn auto_cleaned_text(language: &str, bytes: u64) -> String {
    if is_russian(language) {
        format!(
            "Автоматически освобождено {}",
            format_bytes(bytes, language)
        )
    } else {
        format!("Freed {} automatically", format_bytes(bytes, language))
    }
}

pub fn updater_available_text(language: &str, version: &str) -> String {
    if is_russian(language) {
        format!("Доступна версия Rinse {version}")
    } else {
        format!("Rinse {version} is available")
    }
}

/// Selects user-level scanned categories that scheduled auto-clean may empty: only ids chosen in
/// `allowed`, only categories with something to clean and no scan error. System and advanced
/// categories are never selected.
pub fn auto_clean_ids(scans: &[CategoryScan], allowed: &[String]) -> Vec<String> {
    let allowed: HashSet<&str> = allowed.iter().map(String::as_str).collect();
    scans
        .iter()
        .filter(|scan| {
            scan.group == CategoryGroup::User
                && scan.bytes > 0
                && scan.error.is_none()
                && allowed.contains(scan.id.as_str())
        })
        .map(|scan| scan.id.clone())
        .collect()
}

fn apply_tooltip(app: &AppHandle, language: &str, bytes: Option<u64>) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(tooltip_text(language, bytes)));
    }
}

fn notify(app: &AppHandle, body: &str) {
    if let Err(error) = app
        .notification()
        .builder()
        .title("Rinse")
        .body(body)
        .show()
    {
        tracing::debug!("cannot show background notification: {error}");
    }
}

/// Computes the timer interval, including the `RINSE_BACKGROUND_INTERVAL_SECS` development
/// override (minimum 5 seconds) so background checks can be verified quickly.
pub fn background_interval_secs(hours: u32) -> u64 {
    let hours = if BACKGROUND_INTERVAL_OPTIONS.contains(&hours) {
        hours
    } else {
        DEFAULT_BACKGROUND_INTERVAL_HOURS
    };
    let mut seconds = u64::from(hours) * 3600;
    if let Ok(raw) = std::env::var("RINSE_BACKGROUND_INTERVAL_SECS") {
        if let Ok(override_secs) = raw.trim().parse::<u64>() {
            if override_secs >= 5 {
                tracing::warn!("RINSE_BACKGROUND_INTERVAL_SECS override active: {override_secs}s");
                seconds = override_secs;
            }
        }
    }
    seconds
}

/// Applies preferences synced from the frontend, updates the tray labels/tooltip and persists
/// them for the next window-less session.
pub fn apply_synced_prefs(app: &AppHandle, prefs: BackgroundPrefs) -> Result<(), AppError> {
    let prefs = prefs.normalized();

    let checks = app.state::<BackgroundChecks>();
    checks
        .enabled
        .store(prefs.background_checks, Ordering::SeqCst);
    checks.interval_secs.store(
        background_interval_secs(prefs.background_interval_hours),
        Ordering::SeqCst,
    );
    checks.notify.notify_one();

    let handles = app.state::<tray::TrayHandles>();
    tray::apply_labels(&handles, &prefs.language)?;

    let state = app.state::<BackgroundState>();
    state.replace_prefs(prefs.clone());
    save_prefs(&prefs);
    apply_tooltip(app, &prefs.language, state.last_bytes());
    Ok(())
}

/// Updates the tray tooltip and remembers the last find size for language changes and window-less
/// background ticks.
pub fn set_tray_size(app: &AppHandle, bytes: u64) {
    let state = app.state::<BackgroundState>();
    state.set_last_bytes(bytes);
    let language = state.prefs().language;
    apply_tooltip(app, &language, Some(bytes));
}

/// Marks a close-to-tray request that arrived while a scan or clean job was still using the
/// window. Returns true when a deferred-destroy watcher needs to be spawned.
pub fn request_deferred_close(state: &BackgroundState) -> bool {
    !state.deferred_close.swap(true, Ordering::SeqCst)
}

/// Cancels a deferred close when the user brings the hidden window back from the tray.
pub fn cancel_deferred_close(state: &BackgroundState) {
    state.deferred_close.store(false, Ordering::SeqCst);
}

/// Waits for the running scan/job to finish and then destroys the hidden window so its WebView2
/// processes are released as soon as the work completes.
pub async fn destroy_after_busy(app: AppHandle) {
    let state = app.state::<BackgroundState>();
    loop {
        tokio::time::sleep(Duration::from_millis(200)).await;
        if !state.deferred_close.load(Ordering::SeqCst) {
            return;
        }
        if app.state::<AppState>().is_busy() {
            continue;
        }
        // Give the completed command a moment to deliver its result and update the scan cache.
        tokio::time::sleep(Duration::from_millis(300)).await;
        if !state.deferred_close.load(Ordering::SeqCst) {
            return;
        }
        if app.state::<AppState>().is_busy() {
            continue;
        }
        if state.deferred_close.swap(false, Ordering::SeqCst) {
            if let Some(window) = app.get_webview_window("main") {
                if !window.is_visible().unwrap_or(false) {
                    let _ = window.destroy();
                }
            }
        }
        return;
    }
}

/// Scans user-level categories while holding the shared scan slot.
async fn scan_user_now(app: &AppHandle, exclusions: Vec<String>) -> Option<Vec<CategoryScan>> {
    let app_state = app.state::<AppState>();
    let _guard = match app_state.begin_scan() {
        Ok(guard) => guard,
        Err(error) => {
            tracing::info!("background scan skipped: {error}");
            return None;
        }
    };
    match tokio::task::spawn_blocking(move || {
        scan::scan_user_categories(&exclusions, &scan::real_env, &|_| {})
    })
    .await
    {
        Ok(scans) => Some(scans),
        Err(error) => {
            tracing::warn!("background scan task failed: {error}");
            None
        }
    }
}

/// Scheduled tick with no window: check for an app update (if enabled), scan user categories,
/// update the tooltip, notify about junk and run scheduled auto-clean (if enabled).
pub async fn run_background_tick(app: AppHandle) {
    let state = app.state::<BackgroundState>();
    let prefs = state.prefs();
    if prefs.auto_app_updates {
        run_background_updater_check(app.clone()).await;
    }

    let Some(_work) = try_begin_background_work(&state) else {
        tracing::info!("background tick skipped: a background task is already running");
        return;
    };
    let prefs = state.prefs();
    let Some(scans) = scan_user_now(&app, prefs.exclusions.clone()).await else {
        return;
    };

    state.set_last_scan(scans.clone());
    let total_bytes: u64 = scans.iter().map(|category| category.bytes).sum();
    state.set_last_bytes(total_bytes);
    apply_tooltip(&app, &prefs.language, Some(total_bytes));
    tracing::info!(
        "background scan finished: {} category(ies), {total_bytes} byte(s)",
        scans.len()
    );
    if total_bytes > 0 {
        notify(&app, &junk_found_text(&prefs.language, total_bytes));
    }

    if !prefs.auto_clean {
        return;
    }
    let ids = auto_clean_ids(&scans, &prefs.auto_clean_categories);
    if ids.is_empty() {
        return;
    }
    let app_state = app.state::<AppState>();
    let _job_guard = match app_state.begin_job() {
        Ok(guard) => guard,
        Err(error) => {
            tracing::info!("background auto-clean skipped: {error}");
            return;
        }
    };
    let clean_exclusions = prefs.exclusions.clone();
    let result = tokio::task::spawn_blocking(move || {
        clean::clean_user_categories(&ids, &clean_exclusions, &clean::NoEvents)
    })
    .await;
    match result {
        Ok(Ok(summary)) => {
            commands::record_clean_history(&summary, true);
            state.apply_clean_to_cache(&summary);
            let remaining = state
                .last_scan()
                .map(|items| items.iter().map(|category| category.bytes).sum())
                .unwrap_or(0);
            state.set_last_bytes(remaining);
            apply_tooltip(&app, &prefs.language, Some(remaining));
            tracing::info!(
                "background auto-clean finished: {} byte(s) freed, {} category result(s)",
                summary.freed_bytes,
                summary.results.len()
            );
            if summary.freed_bytes > 0 {
                notify(
                    &app,
                    &auto_cleaned_text(&prefs.language, summary.freed_bytes),
                );
            }
        }
        Ok(Err(error)) => tracing::warn!("background auto-clean failed: {error}"),
        Err(error) => tracing::warn!("background auto-clean task failed: {error}"),
    }
}

/// Startup scan for `--minimized` launches: updates the cache and tooltip silently, without
/// sending a notification and without running auto-clean.
async fn run_startup_scan(app: AppHandle) {
    let state = app.state::<BackgroundState>();
    let Some(_work) = try_begin_background_work(&state) else {
        return;
    };
    let prefs = state.prefs();
    let Some(scans) = scan_user_now(&app, prefs.exclusions.clone()).await else {
        return;
    };
    state.set_last_scan(scans.clone());
    let total_bytes: u64 = scans.iter().map(|category| category.bytes).sum();
    state.set_last_bytes(total_bytes);
    apply_tooltip(&app, &prefs.language, Some(total_bytes));
    tracing::info!(
        "startup background scan finished: {} category(ies), {total_bytes} byte(s)",
        scans.len()
    );
}

/// Checks for a new Rinse release from Rust and notifies once per version.
pub async fn run_background_updater_check(app: AppHandle) {
    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(error) => {
            tracing::debug!("background updater is not configured: {error}");
            return;
        }
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => return,
        Err(error) => {
            tracing::debug!("background app update check failed: {error}");
            return;
        }
    };
    let state = app.state::<BackgroundState>();
    if !state.mark_updater_notified(&update.version) {
        return;
    }
    let prefs = state.prefs();
    notify(
        &app,
        &updater_available_text(&prefs.language, &update.version),
    );
}

/// Emits the existing event when a window is alive (the UI handles the check, keeping its list
/// fresh), otherwise runs the check entirely in Rust.
pub async fn trigger_scheduled_check(app: AppHandle) {
    if app.get_webview_window("main").is_some() {
        let _ = app.emit(EVENT_BACKGROUND_CHECK, ());
        return;
    }
    run_background_tick(app).await;
}

/// Startup checks for `--minimized` launches where no window is created at login.
pub fn spawn_startup_checks(app: AppHandle, prefs: &BackgroundPrefs) {
    if prefs.auto_scan {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            run_startup_scan(app).await;
        });
    }
    if prefs.auto_app_updates {
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(STARTUP_UPDATE_DELAY_SECS)).await;
            run_background_updater_check(app).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rinse_core::errors::ErrorCode;

    fn category(
        id: &str,
        group: CategoryGroup,
        bytes: u64,
        error: Option<AppError>,
    ) -> CategoryScan {
        CategoryScan {
            id: id.to_string(),
            group,
            requires_admin: group.requires_admin(),
            default_checked: true,
            auto_clean: true,
            bytes,
            files: if bytes > 0 { 1 } else { 0 },
            error,
        }
    }

    #[test]
    fn prefs_have_safe_defaults_and_camel_case_serialization() {
        let raw = r#"{ "backgroundIntervalHours": 7, "autoCleanCategories": [] }"#;
        let prefs: BackgroundPrefs = serde_json::from_str::<BackgroundPrefs>(raw)
            .expect("prefs")
            .normalized();
        assert!(prefs.language == "en" || prefs.language == "ru");
        assert!(prefs.auto_scan);
        assert!(prefs.auto_app_updates);
        assert!(prefs.background_checks);
        assert!(!prefs.auto_clean);
        assert_eq!(
            prefs.background_interval_hours,
            DEFAULT_BACKGROUND_INTERVAL_HOURS
        );
        assert!(prefs.auto_clean_categories.is_empty());

        let defaults = BackgroundPrefs::default();
        assert_eq!(
            defaults.auto_clean_categories,
            default_auto_clean_categories()
        );
        assert!(defaults
            .auto_clean_categories
            .contains(&"user_temp".to_string()));
        assert!(!defaults
            .auto_clean_categories
            .contains(&"recycle_bin".to_string()));
        assert!(!defaults
            .auto_clean_categories
            .contains(&"windows_temp".to_string()));

        let json = serde_json::to_string(&prefs).expect("json");
        assert!(json.contains("\"autoScan\":true"));
        assert!(json.contains("\"autoAppUpdates\":true"));
        assert!(json.contains("\"backgroundChecks\":true"));
        assert!(json.contains("\"backgroundIntervalHours\":3"));
        assert!(json.contains("\"autoClean\":false"));
        assert!(json.contains("\"autoCleanCategories\":[]"));
        assert!(json.contains("\"exclusions\":[]"));
        assert!(!json.contains("auto_scan"));
    }

    #[test]
    fn prefs_normalize_language_categories_and_exclusions() {
        let raw = r#"{
            "language": "de",
            "autoScan": false,
            "backgroundIntervalHours": 7,
            "autoClean": true,
            "autoCleanCategories": [
                "windows_temp",
                "browser_cache",
                "user_temp",
                "browser_cache",
                "recycle_bin",
                "nope"
            ],
            "exclusions": [
                "C:/Temp/Keep/",
                "relative",
                "C:/TEMP/KEEP",
                "D:\\Games\\Cache",
                "C:\\"
            ]
        }"#;
        let prefs = serde_json::from_str::<BackgroundPrefs>(raw)
            .expect("prefs")
            .normalized();
        assert_eq!(prefs.language, "en");
        assert!(!prefs.auto_scan);
        assert_eq!(prefs.background_interval_hours, 3);
        assert!(prefs.auto_clean);
        // Registry order, user-level only, deduplicated and without unknowns.
        assert_eq!(
            prefs.auto_clean_categories,
            vec![
                "user_temp".to_string(),
                "recycle_bin".to_string(),
                "browser_cache".to_string()
            ]
        );
        assert_eq!(
            prefs.exclusions,
            vec!["c:\\temp\\keep".to_string(), "d:\\games\\cache".to_string()]
        );

        let russian = BackgroundPrefs {
            language: "RU".to_string(),
            ..BackgroundPrefs::default()
        }
        .normalized();
        assert_eq!(russian.language, "ru");
    }

    #[test]
    fn formats_bytes_and_localizes_tooltip_and_messages() {
        assert_eq!(format_bytes(0, "en"), "0 B");
        assert_eq!(format_bytes(1024, "en"), "1 KB");
        assert_eq!(format_bytes(1536, "en"), "1.5 KB");
        assert_eq!(format_bytes(1536, "ru"), "1,5 KB");
        assert_eq!(format_bytes(1024u64 * 1024 * 1024 * 5 / 2, "en"), "2.5 GB");
        assert_eq!(format_bytes(1024 * 1024 * 1024 * 1024, "en"), "1 TB");

        assert_eq!(tooltip_text("en", None), "Rinse");
        assert_eq!(tooltip_text("en", Some(0)), "Rinse — nothing to clean");
        assert_eq!(tooltip_text("en", Some(1536)), "Rinse — found: 1.5 KB");
        assert_eq!(tooltip_text("ru", Some(0)), "Rinse — чисто");
        assert_eq!(tooltip_text("ru", Some(1536)), "Rinse — найдено: 1,5 KB");

        assert_eq!(
            tray_labels("en"),
            ("Open Rinse", "Scan for junk", "Quit Rinse")
        );
        assert_eq!(
            tray_labels("ru"),
            ("Открыть Rinse", "Проверить мусор", "Выход из Rinse")
        );
        assert_eq!(junk_found_text("en", 2048), "Found 2 KB of junk");
        assert_eq!(junk_found_text("ru", 2048), "Найдено мусора: 2 KB");
        assert_eq!(auto_cleaned_text("en", 1024), "Freed 1 KB automatically");
        assert_eq!(
            auto_cleaned_text("ru", 1024),
            "Автоматически освобождено 1 KB"
        );
        assert_eq!(
            updater_available_text("en", "0.2.0"),
            "Rinse 0.2.0 is available"
        );
        assert_eq!(
            updater_available_text("ru", "0.2.0"),
            "Доступна версия Rinse 0.2.0"
        );
    }

    #[test]
    fn auto_clean_selects_only_allowed_clean_user_categories() {
        let scans = vec![
            category("user_temp", CategoryGroup::User, 100, None),
            category("browser_cache", CategoryGroup::User, 0, None),
            category(
                "app_cache",
                CategoryGroup::User,
                50,
                Some(AppError::new(ErrorCode::IoFailed)),
            ),
            category("recycle_bin", CategoryGroup::User, 200, None),
            category("windows_temp", CategoryGroup::System, 300, None),
        ];
        let allowed = vec![
            "user_temp".to_string(),
            "browser_cache".to_string(),
            "app_cache".to_string(),
            "windows_temp".to_string(),
        ];
        assert_eq!(auto_clean_ids(&scans, &allowed), vec!["user_temp"]);

        let with_recycle = vec!["user_temp".to_string(), "recycle_bin".to_string()];
        assert_eq!(
            auto_clean_ids(&scans, &with_recycle),
            vec!["user_temp", "recycle_bin"]
        );
        assert!(auto_clean_ids(&scans, &[]).is_empty());
    }

    #[test]
    fn deferred_close_requests_can_be_cancelled() {
        let state = BackgroundState::new(BackgroundPrefs::default());
        assert!(request_deferred_close(&state));
        assert!(!request_deferred_close(&state));
        cancel_deferred_close(&state);
        assert!(request_deferred_close(&state));
    }
}
