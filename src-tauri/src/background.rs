//! Background cleanup checks without a WebView2 window.
//!
//! When the window is closed to the tray it is destroyed, so periodic checks run in Rust: they
//! scan the same user-level categories as the UI, update the tray tooltip, send deduplicated
//! Windows notifications, optionally run the scheduled auto-clean and cache the last scan result
//! so the recreated window can show it immediately. Settings live in `settings.json` (owned by
//! `rinse_core::settings`), shared with the UI.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rinse_core::clean;
use rinse_core::errors::{AppError, ErrorCode};
use rinse_core::model::{CategoryGroup, CategoryScan, CleanStatus, CleanSummary};
use rinse_core::notifications::{self, NotificationState};
use rinse_core::scan;
use rinse_core::settings::{self, Settings};
use rinse_core::state::AppState;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::Notify;

use crate::commands;
use crate::tray::{self, BackgroundChecks, EVENT_BACKGROUND_CHECK};

pub const EVENT_NOTIFICATION_ACTION: &str = "notification-action";
const BACKGROUND_INTERVAL_OPTIONS: [u32; 5] = [1, 3, 6, 12, 24];
const DEFAULT_BACKGROUND_INTERVAL_HOURS: u32 = 3;
const STARTUP_UPDATE_DELAY_SECS: u64 = 5;

pub struct BackgroundState {
    settings: Mutex<Settings>,
    last_scan: Mutex<Option<Vec<CategoryScan>>>,
    last_bytes: Mutex<Option<u64>>,
    notification_state: Mutex<NotificationState>,
    pending_check: AtomicBool,
    pending_notification_action: Mutex<Option<String>>,
    background_running: AtomicBool,
    background_done: Notify,
    notified_update_version: Mutex<Option<String>>,
    deferred_close: AtomicBool,
}

impl BackgroundState {
    pub fn new(settings: Settings) -> Self {
        let notification_state = notifications::load_state(&paths_data_dir());
        Self {
            settings: Mutex::new(settings),
            last_scan: Mutex::new(None),
            last_bytes: Mutex::new(None),
            notification_state: Mutex::new(notification_state),
            pending_check: AtomicBool::new(false),
            pending_notification_action: Mutex::new(None),
            background_running: AtomicBool::new(false),
            background_done: Notify::new(),
            notified_update_version: Mutex::new(None),
            deferred_close: AtomicBool::new(false),
        }
    }

    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    pub fn replace_settings(&self, settings: Settings) {
        *lock(&self.settings) = settings;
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

    pub fn take_pending_notification_action(&self) -> Option<String> {
        lock(&self.pending_notification_action).take()
    }

    /// Waits for an in-flight background scan/auto-clean tick to finish so a user-triggered
    /// command never fails with "already running" just because a scheduled check was in progress.
    pub async fn wait_for_background_tick(&self) {
        while self.background_running.load(Ordering::SeqCst) {
            self.background_done.notified().await;
        }
    }

    /// Clears the junk-notification dedup state after a clean.
    pub fn clear_junk_notification(&self) {
        let mut state = lock(&self.notification_state);
        if state.junk_bytes != 0 || state.last_notified_at.is_some() {
            notifications::clear_notified(&mut state);
            notifications::save_state(&paths_data_dir(), &state);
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

fn paths_data_dir() -> std::path::PathBuf {
    rinse_core::paths::data_dir()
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

fn language_code(language: &str) -> &'static str {
    match settings::language_from_locale(language) {
        "ru" => "ru",
        "de" => "de",
        "fr" => "fr",
        "es" => "es",
        "pl" => "pl",
        _ => "en",
    }
}

pub fn tray_labels(language: &str) -> (&'static str, &'static str, &'static str) {
    match language_code(language) {
        "ru" => ("Открыть Rinse", "Проверить мусор", "Выход из Rinse"),
        "de" => ("Rinse öffnen", "Nach Junk suchen", "Rinse beenden"),
        "fr" => (
            "Ouvrir Rinse",
            "Rechercher des fichiers inutiles",
            "Quitter Rinse",
        ),
        "es" => ("Abrir Rinse", "Buscar archivos basura", "Salir de Rinse"),
        "pl" => ("Otwórz Rinse", "Sprawdź śmieci", "Zakończ Rinse"),
        _ => ("Open Rinse", "Scan for junk", "Quit Rinse"),
    }
}

/// Formats a byte count like the frontend `formatBytes`: binary units, no decimals for bytes and
/// up to two trimmed decimals for larger units; non-English locales use a decimal comma.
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
    let number = if language_code(language) == "en" {
        trimmed.to_string()
    } else {
        trimmed.replace('.', ",")
    };
    format!("{number} {}", UNITS[unit])
}

pub fn tooltip_text(language: &str, bytes: Option<u64>) -> String {
    let Some(bytes) = bytes else {
        return "Rinse".to_string();
    };
    match (language_code(language), bytes == 0) {
        ("ru", true) => "Rinse — чисто".to_string(),
        ("ru", false) => format!("Rinse — найдено: {}", format_bytes(bytes, language)),
        ("de", true) => "Rinse — nichts zu bereinigen".to_string(),
        ("de", false) => format!("Rinse — gefunden: {}", format_bytes(bytes, language)),
        ("fr", true) => "Rinse — rien à nettoyer".to_string(),
        ("fr", false) => format!("Rinse — trouvé : {}", format_bytes(bytes, language)),
        ("es", true) => "Rinse — nada que limpiar".to_string(),
        ("es", false) => format!("Rinse — encontrado: {}", format_bytes(bytes, language)),
        ("pl", true) => "Rinse — nic do czyszczenia".to_string(),
        ("pl", false) => format!("Rinse — znaleziono: {}", format_bytes(bytes, language)),
        (_, true) => "Rinse — nothing to clean".to_string(),
        (_, false) => format!("Rinse — found: {}", format_bytes(bytes, language)),
    }
}

pub fn junk_found_text(language: &str, bytes: u64) -> String {
    let size = format_bytes(bytes, language);
    match language_code(language) {
        "ru" => format!("Найдено мусора: {size}"),
        "de" => format!("Junk gefunden: {size}"),
        "fr" => format!("Fichiers inutiles trouvés : {size}"),
        "es" => format!("Se encontraron {size} de archivos basura"),
        "pl" => format!("Znaleziono śmieci: {size}"),
        _ => format!("Found {size} of junk"),
    }
}

pub fn auto_cleaned_text(language: &str, bytes: u64) -> String {
    let size = format_bytes(bytes, language);
    match language_code(language) {
        "ru" => format!("Автоматически освобождено {size}"),
        "de" => format!("Automatisch {size} freigegeben"),
        "fr" => format!("{size} libérés automatiquement"),
        "es" => format!("Se liberaron {size} automáticamente"),
        "pl" => format!("Automatycznie zwolniono {size}"),
        _ => format!("Freed {size} automatically"),
    }
}

pub fn updater_available_text(language: &str, version: &str) -> String {
    match language_code(language) {
        "ru" => format!("Доступна версия Rinse {version}"),
        "de" => format!("Rinse {version} ist verfügbar"),
        "fr" => format!("Rinse {version} est disponible"),
        "es" => format!("Rinse {version} está disponible"),
        "pl" => format!("Dostępna jest wersja Rinse {version}"),
        _ => format!("Rinse {version} is available"),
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

fn notify(app: &AppHandle, body: &str, kind: &str) {
    if let Err(error) = app
        .notification()
        .builder()
        .title("Rinse")
        .body(body)
        .extra("kind", kind)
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

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Applies settings from the UI: persists `settings.json`, updates the background timer, tray
/// labels and tooltip. Returns the normalized settings that were saved.
pub fn apply_settings(app: &AppHandle, settings: Settings) -> Result<Settings, AppError> {
    let normalized = settings.normalized();
    let saved = settings::save(&paths_data_dir(), normalized.clone())
        .map_err(|err| AppError::with_detail(ErrorCode::IoFailed, err.to_string()))?;

    let checks = app.state::<BackgroundChecks>();
    checks
        .enabled
        .store(saved.background_checks, Ordering::SeqCst);
    checks.interval_secs.store(
        background_interval_secs(saved.background_interval_hours),
        Ordering::SeqCst,
    );
    checks.notify.notify_one();

    let language = saved.effective_language();
    let handles = app.state::<tray::TrayHandles>();
    tray::apply_labels(&handles, &language)?;

    let state = app.state::<BackgroundState>();
    state.replace_settings(saved.clone());
    apply_tooltip(app, &language, state.last_bytes());
    Ok(saved)
}

/// Updates the tray tooltip and remembers the last find size for language changes and window-less
/// background ticks.
pub fn set_tray_size(app: &AppHandle, bytes: u64) {
    let state = app.state::<BackgroundState>();
    state.set_last_bytes(bytes);
    let language = state.settings().effective_language();
    apply_tooltip(app, &language, Some(bytes));
}

/// Shows a deduplicated “junk found” notification (new amount, noticeable change, or once per
/// 24 hours). A zero amount clears the dedup state instead. Returns true when a toast was shown.
pub fn notify_junk(app: &AppHandle, bytes: u64) -> bool {
    let state = app.state::<BackgroundState>();
    let now = unix_now();
    let should_show = {
        let mut notification_state = lock(&state.notification_state);
        if bytes == 0 {
            if notification_state.junk_bytes != 0 || notification_state.last_notified_at.is_some() {
                notifications::clear_notified(&mut notification_state);
                notifications::save_state(&paths_data_dir(), &notification_state);
            }
            false
        } else if notifications::should_notify(&notification_state, bytes, now) {
            notifications::record_notification(&mut notification_state, bytes, now);
            notifications::save_state(&paths_data_dir(), &notification_state);
            true
        } else {
            false
        }
    };
    if !should_show {
        return false;
    }
    let language = state.settings().effective_language();
    notify(app, &junk_found_text(&language, bytes), "junk");
    true
}

/// Records a notification click and brings up the main window. The frontend picks the action up
/// via `take_pending_notification_action` / the `notification-action` event.
pub fn handle_notification_action(app: &AppHandle, kind: &str) {
    let state = app.state::<BackgroundState>();
    *lock(&state.pending_notification_action) = Some(kind.to_string());
    tray::show_main_window(app);
    let _ = app.emit(EVENT_NOTIFICATION_ACTION, kind.to_string());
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
    let control = app_state.control();
    match tokio::task::spawn_blocking(move || {
        scan::scan_user_categories(&exclusions, &scan::real_env, &control, &|_| {})
    })
    .await
    {
        Ok(outcome) => Some(outcome.categories),
        Err(error) => {
            tracing::warn!("background scan task failed: {error}");
            None
        }
    }
}

/// Scheduled tick with no window: check for an app update (if enabled), scan user categories,
/// update the tooltip, notify about junk (deduplicated) and run scheduled auto-clean (if enabled).
pub async fn run_background_tick(app: AppHandle) {
    let state = app.state::<BackgroundState>();
    let settings_now = state.settings();
    if settings_now.auto_app_updates {
        run_background_updater_check(app.clone()).await;
    }

    let Some(_work) = try_begin_background_work(&state) else {
        tracing::info!("background tick skipped: a background task is already running");
        return;
    };
    let settings_now = state.settings();
    let Some(scans) = scan_user_now(&app, settings_now.exclusions.clone()).await else {
        return;
    };

    state.set_last_scan(scans.clone());
    let total_bytes: u64 = scans.iter().map(|category| category.bytes).sum();
    state.set_last_bytes(total_bytes);
    apply_tooltip(&app, &settings_now.effective_language(), Some(total_bytes));
    tracing::info!(
        "background scan finished: {} category(ies), {total_bytes} byte(s)",
        scans.len()
    );
    notify_junk(&app, total_bytes);

    if !settings_now.auto_clean {
        return;
    }
    let ids = auto_clean_ids(&scans, &settings_now.auto_clean_categories);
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
    let control = app_state.control();
    let clean_exclusions = settings_now.exclusions.clone();
    let result = tokio::task::spawn_blocking(move || {
        clean::clean_user_categories(&ids, &clean_exclusions, &control, &clean::NoEvents)
    })
    .await;
    match result {
        Ok(Ok(summary)) => {
            commands::record_clean_history(&summary, true);
            state.clear_junk_notification();
            state.apply_clean_to_cache(&summary);
            let remaining = state
                .last_scan()
                .map(|items| items.iter().map(|category| category.bytes).sum())
                .unwrap_or(0);
            state.set_last_bytes(remaining);
            let language = settings_now.effective_language();
            apply_tooltip(&app, &language, Some(remaining));
            tracing::info!(
                "background auto-clean finished: {} byte(s) freed, {} category result(s)",
                summary.freed_bytes,
                summary.results.len()
            );
            if summary.freed_bytes > 0 {
                notify(
                    &app,
                    &auto_cleaned_text(&language, summary.freed_bytes),
                    "auto_clean",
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
    let settings_now = state.settings();
    let Some(scans) = scan_user_now(&app, settings_now.exclusions.clone()).await else {
        return;
    };
    state.set_last_scan(scans.clone());
    let total_bytes: u64 = scans.iter().map(|category| category.bytes).sum();
    state.set_last_bytes(total_bytes);
    apply_tooltip(&app, &settings_now.effective_language(), Some(total_bytes));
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
    let language = state.settings().effective_language();
    notify(
        &app,
        &updater_available_text(&language, &update.version),
        "updater",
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
pub fn spawn_startup_checks(app: AppHandle, settings_now: &Settings) {
    if settings_now.auto_scan {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            run_startup_scan(app).await;
        });
    }
    if settings_now.auto_app_updates {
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
    fn formats_bytes_and_localizes_messages_for_all_languages() {
        assert_eq!(format_bytes(0, "en"), "0 B");
        assert_eq!(format_bytes(1024, "en"), "1 KB");
        assert_eq!(format_bytes(1536, "en"), "1.5 KB");
        assert_eq!(format_bytes(1536, "ru"), "1,5 KB");
        assert_eq!(format_bytes(1536, "de"), "1,5 KB");
        assert_eq!(format_bytes(1536, "fr"), "1,5 KB");
        assert_eq!(format_bytes(1536, "es"), "1,5 KB");
        assert_eq!(format_bytes(1536, "pl"), "1,5 KB");
        assert_eq!(format_bytes(1024u64 * 1024 * 1024 * 5 / 2, "en"), "2.5 GB");
        assert_eq!(format_bytes(1024 * 1024 * 1024 * 1024, "en"), "1 TB");

        assert_eq!(tooltip_text("en", None), "Rinse");
        assert_eq!(tooltip_text("en", Some(0)), "Rinse — nothing to clean");
        assert_eq!(tooltip_text("en", Some(1536)), "Rinse — found: 1.5 KB");
        assert_eq!(tooltip_text("ru", Some(0)), "Rinse — чисто");
        assert_eq!(tooltip_text("ru", Some(1536)), "Rinse — найдено: 1,5 KB");
        assert_eq!(tooltip_text("de", Some(0)), "Rinse — nichts zu bereinigen");
        assert_eq!(tooltip_text("fr", Some(0)), "Rinse — rien à nettoyer");
        assert_eq!(tooltip_text("es", Some(0)), "Rinse — nada que limpiar");
        assert_eq!(tooltip_text("pl", Some(0)), "Rinse — nic do czyszczenia");

        assert_eq!(
            tray_labels("en"),
            ("Open Rinse", "Scan for junk", "Quit Rinse")
        );
        assert_eq!(
            tray_labels("ru"),
            ("Открыть Rinse", "Проверить мусор", "Выход из Rinse")
        );
        assert_eq!(tray_labels("de").0, "Rinse öffnen");
        assert_eq!(tray_labels("fr").0, "Ouvrir Rinse");
        assert_eq!(tray_labels("es").0, "Abrir Rinse");
        assert_eq!(tray_labels("pl").0, "Otwórz Rinse");

        assert_eq!(junk_found_text("en", 2048), "Found 2 KB of junk");
        assert_eq!(junk_found_text("ru", 2048), "Найдено мусора: 2 KB");
        assert!(junk_found_text("de", 2048).contains("2 KB"));
        assert!(junk_found_text("fr", 2048).contains("2 KB"));
        assert!(junk_found_text("es", 2048).contains("2 KB"));
        assert!(junk_found_text("pl", 2048).contains("2 KB"));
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
        assert_eq!(
            updater_available_text("de", "0.2.0"),
            "Rinse 0.2.0 ist verfügbar"
        );
        assert_eq!(
            updater_available_text("fr", "0.2.0"),
            "Rinse 0.2.0 est disponible"
        );
        assert_eq!(
            updater_available_text("es", "0.2.0"),
            "Rinse 0.2.0 está disponible"
        );
        assert_eq!(
            updater_available_text("pl", "0.2.0"),
            "Dostępna jest wersja Rinse 0.2.0"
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
        let state = BackgroundState::new(Settings::default());
        assert!(request_deferred_close(&state));
        assert!(!request_deferred_close(&state));
        cancel_deferred_close(&state);
        assert!(request_deferred_close(&state));
    }
}
