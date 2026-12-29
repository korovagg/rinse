//! Tauri commands: thin adapters over `rinse-core` plus the scan/clean orchestrators.

use std::path::PathBuf;

use tauri::{AppHandle, Emitter, State};

use rinse_core::clean::{self, CleanEvents};
use rinse_core::errors::{AppError, ErrorCode};
use rinse_core::helper::{HelperControl, HelperMessage};
use rinse_core::large_files::{self, LargeScanEvents};
use rinse_core::model::*;
use rinse_core::settings::{self, Settings};
use rinse_core::state::AppState;
use rinse_core::{clipboard, history, links, paths, scan, startup};

use crate::background::{self, BackgroundState};
use crate::elevated::{self, HelperControlState};

pub const EVENT_SCAN_PROGRESS: &str = "scan-progress";
pub const EVENT_CLEAN_PROGRESS: &str = "clean-progress";
pub const EVENT_LARGE_SCAN_PROGRESS: &str = "large-scan-progress";
pub const EVENT_LOG_LINE: &str = "log-line";

fn emit_log(app: &AppHandle, line: &str) {
    let _ = app.emit(EVENT_LOG_LINE, line.to_string());
}

fn internal_error(context: &str, err: impl std::fmt::Display) -> AppError {
    AppError::with_detail(ErrorCode::Internal, format!("{context}: {err}"))
}

struct AppCleanEvents {
    app: AppHandle,
}

impl CleanEvents for AppCleanEvents {
    fn progress(&self, progress: CleanProgress) {
        let _ = self.app.emit(EVENT_CLEAN_PROGRESS, progress);
    }

    fn log(&self, line: &str) {
        emit_log(&self.app, line);
    }
}

struct AppLargeScanEvents {
    app: AppHandle,
}

impl LargeScanEvents for AppLargeScanEvents {
    fn progress(&self, progress: LargeScanProgress) {
        let _ = self.app.emit(EVENT_LARGE_SCAN_PROGRESS, progress);
    }
}

/// Measures user-level categories in this (non-elevated) process.
#[tauri::command]
pub async fn scan_user_junk(
    app: AppHandle,
    state: State<'_, AppState>,
    background_state: State<'_, BackgroundState>,
    exclusions: Vec<String>,
) -> Result<ScanOutcome, AppError> {
    background_state.wait_for_background_tick().await;
    let _guard = state.begin_scan()?;
    let control = state.control();
    tracing::info!("user category scan started");
    let worker = app.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        scan::scan_user_categories(&exclusions, &scan::real_env, &control, &|progress| {
            let _ = worker.emit(EVENT_SCAN_PROGRESS, progress);
        })
    })
    .await
    .map_err(|err| internal_error("scan task failed", err))?;
    background_state.set_last_scan(outcome.categories.clone());
    let total_bytes: u64 = outcome
        .categories
        .iter()
        .map(|category| category.bytes)
        .sum();
    if outcome.cancelled {
        tracing::info!(
            "user category scan cancelled: {} category(ies), {total_bytes} byte(s)",
            outcome.categories.len()
        );
        emit_log(&app, "User scan cancelled");
    } else {
        tracing::info!(
            "user category scan finished: {} category(ies), {total_bytes} byte(s)",
            outcome.categories.len()
        );
        emit_log(
            &app,
            &format!(
                "User scan finished: {} category(ies), {total_bytes} byte(s)",
                outcome.categories.len()
            ),
        );
    }
    Ok(outcome)
}

/// Measures system and advanced categories in the elevated helper (one UAC prompt).
#[tauri::command]
pub async fn scan_system_junk(
    app: AppHandle,
    state: State<'_, AppState>,
    background_state: State<'_, BackgroundState>,
    helper_control: State<'_, HelperControlState>,
    exclusions: Vec<String>,
) -> Result<ScanOutcome, AppError> {
    // A new helper operation starts with a clean cancel state; a cancel arriving after this point
    // (including while UAC is still open) is kept and delivered when the helper connects.
    helper_control.reset_pending_cancel();
    background_state.wait_for_background_tick().await;
    let _guard = state.begin_scan()?;
    tracing::info!("system category scan started (elevated helper)");
    let worker = app.clone();
    let outcome =
        elevated::scan_system(exclusions, &helper_control, move |message| match message {
            HelperMessage::ScanProgress { progress } => {
                let _ = worker.emit(EVENT_SCAN_PROGRESS, progress);
            }
            HelperMessage::Log { line } => {
                tracing::info!("helper: {line}");
                emit_log(&worker, &line);
            }
            _ => {}
        })
        .await?;
    if outcome.cancelled {
        tracing::info!(
            "system category scan cancelled: {} category(ies)",
            outcome.categories.len()
        );
        emit_log(&app, "System scan cancelled");
    } else {
        tracing::info!(
            "system category scan finished: {} category(ies)",
            outcome.categories.len()
        );
        emit_log(
            &app,
            &format!(
                "System scan finished: {} category(ies)",
                outcome.categories.len()
            ),
        );
    }
    Ok(outcome)
}

pub fn record_clean_history(summary: &CleanSummary, auto: bool) {
    if summary.freed_bytes == 0
        && summary
            .results
            .iter()
            .all(|result| result.deleted_files == 0)
    {
        return;
    }
    let entry = HistoryEntry {
        timestamp: history::now_timestamp(),
        kind: if auto {
            HistoryKind::AutoClean
        } else {
            HistoryKind::Clean
        },
        bytes: summary.freed_bytes,
        categories: summary
            .results
            .iter()
            .filter(|result| result.freed_bytes > 0 || result.deleted_files > 0)
            .map(|result| HistoryCategory {
                id: result.id.clone(),
                freed_bytes: result.freed_bytes,
                deleted_files: result.deleted_files,
            })
            .collect(),
        files: None,
        cancelled: summary.cancelled,
    };
    if let Err(err) = history::record(&paths::data_dir(), &entry) {
        tracing::warn!("cannot write history: {err}");
    }
}

/// Cleans the selected categories: user-level ids in this process, then system/advanced ids in
/// the elevated helper (one UAC prompt). A declined UAC prompt does not fail the whole command:
/// the user-level part is kept and every system category is reported as failed. The combined run
/// is recorded in `history.json`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn clean_junk(
    app: AppHandle,
    state: State<'_, AppState>,
    background_state: State<'_, BackgroundState>,
    helper_control: State<'_, HelperControlState>,
    user_ids: Vec<String>,
    system_ids: Vec<String>,
    exclusions: Vec<String>,
    auto: bool,
) -> Result<CleanSummary, AppError> {
    if user_ids.is_empty() && system_ids.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidRequest));
    }
    if auto && !system_ids.is_empty() {
        return Err(AppError::with_detail(
            ErrorCode::InvalidRequest,
            "auto-clean cannot include system categories",
        ));
    }
    // Reset any stale pending helper cancel before starting a new clean operation; a cancel
    // arriving from here on is remembered even if the elevated helper has not connected yet.
    helper_control.reset_pending_cancel();
    background_state.wait_for_background_tick().await;
    let _guard = state.begin_job()?;
    let control = state.control();
    tracing::info!(
        "clean started: {} user category(ies), {} system category(ies), auto={auto}",
        user_ids.len(),
        system_ids.len()
    );
    let mut summary = CleanSummary {
        results: Vec::new(),
        freed_bytes: 0,
        cancelled: false,
    };

    if !user_ids.is_empty() {
        let worker = app.clone();
        let exclusions_for_user = exclusions.clone();
        let user_control = control.clone();
        let user_summary = tokio::task::spawn_blocking(move || {
            clean::clean_user_categories(
                &user_ids,
                &exclusions_for_user,
                &user_control,
                &AppCleanEvents { app: worker },
            )
        })
        .await
        .map_err(|err| internal_error("clean task failed", err))??;
        summary.freed_bytes += user_summary.freed_bytes;
        summary.cancelled |= user_summary.cancelled;
        summary.results.extend(user_summary.results);
    }

    if !system_ids.is_empty() {
        if summary.cancelled {
            // Cancellation arrived during the user-level part: the system categories were never
            // started and are reported as cancelled instead of cleaned.
            for id in &system_ids {
                let _ = app.emit(
                    EVENT_CLEAN_PROGRESS,
                    CleanProgress {
                        id: id.clone(),
                        phase: CleanPhase::Cancelled,
                        freed_bytes: Some(0),
                        deleted_files: Some(0),
                        skipped_files: Some(0),
                        error: None,
                    },
                );
                summary.results.push(CategoryCleanResult {
                    id: id.clone(),
                    status: CleanStatus::Cancelled,
                    freed_bytes: 0,
                    deleted_files: 0,
                    skipped_files: 0,
                    error: None,
                });
            }
        } else {
            let worker = app.clone();
            match elevated::clean_system(
                system_ids.clone(),
                exclusions.clone(),
                &helper_control,
                move |message| match message {
                    HelperMessage::CleanProgress { progress } => {
                        let _ = worker.emit(EVENT_CLEAN_PROGRESS, progress);
                    }
                    HelperMessage::Log { line } => {
                        tracing::info!("helper: {line}");
                        emit_log(&worker, &line);
                    }
                    _ => {}
                },
            )
            .await
            {
                Ok(system_summary) => {
                    summary.freed_bytes += system_summary.freed_bytes;
                    summary.cancelled |= system_summary.cancelled;
                    summary.results.extend(system_summary.results);
                }
                Err(error) => {
                    tracing::warn!("system clean failed: {error}");
                    emit_log(&app, &format!("System clean failed: {error}"));
                    for id in &system_ids {
                        let _ = app.emit(
                            EVENT_CLEAN_PROGRESS,
                            CleanProgress {
                                id: id.clone(),
                                phase: CleanPhase::Failed,
                                freed_bytes: Some(0),
                                deleted_files: Some(0),
                                skipped_files: Some(0),
                                error: Some(error.clone()),
                            },
                        );
                        summary.results.push(CategoryCleanResult {
                            id: id.clone(),
                            status: CleanStatus::Failed,
                            freed_bytes: 0,
                            deleted_files: 0,
                            skipped_files: 0,
                            error: Some(error.clone()),
                        });
                    }
                }
            }
        }
    }

    record_clean_history(&summary, auto);
    // A completed (or cancelled) clean resets the junk-notification dedup state so remaining or
    // newly appearing junk is announced again.
    background_state.clear_junk_notification();
    background_state.apply_clean_to_cache(&summary);
    if summary.cancelled {
        tracing::info!(
            "clean cancelled: {} byte(s) freed, {} category result(s)",
            summary.freed_bytes,
            summary.results.len()
        );
        emit_log(&app, "Clean cancelled");
    } else {
        tracing::info!(
            "clean finished: {} byte(s) freed, {} category result(s)",
            summary.freed_bytes,
            summary.results.len()
        );
    }
    Ok(summary)
}

/// Scans all fixed drives for files of at least `min_size_mb` megabytes.
#[tauri::command]
pub async fn scan_large_files(
    app: AppHandle,
    state: State<'_, AppState>,
    min_size_mb: u64,
    exclusions: Vec<String>,
) -> Result<LargeScanResult, AppError> {
    if min_size_mb == 0 || min_size_mb > large_files::MAX_THRESHOLD_MB {
        return Err(AppError::with_detail(
            ErrorCode::InvalidRequest,
            "unsupported size threshold",
        ));
    }
    let guard = state.begin_large_scan()?;
    let cancel = guard.cancel_flag();
    tracing::info!("large file scan started (>= {min_size_mb} MB)");
    let worker = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        large_files::scan_large_files(
            min_size_mb,
            &exclusions,
            &scan::real_env,
            &cancel,
            &AppLargeScanEvents { app: worker },
        )
    })
    .await
    .map_err(|err| internal_error("large file scan task failed", err))?;
    drop(guard);
    match result {
        Ok(scan_result) => {
            tracing::info!(
                "large file scan finished: {} found ({} byte(s)), {} file(s) scanned",
                scan_result.total_found,
                scan_result.total_bytes,
                scan_result.scanned_files
            );
            emit_log(
                &app,
                &format!(
                    "Large file scan finished: {} file(s) found, {} byte(s) total",
                    scan_result.total_found, scan_result.total_bytes
                ),
            );
            Ok(scan_result)
        }
        Err(error) => {
            if error.code == ErrorCode::LargeScanCancelled {
                tracing::info!("large file scan cancelled");
                emit_log(&app, "Large file scan cancelled");
            }
            Err(error)
        }
    }
}

/// Asks the running category scan (user or system/advanced) to stop at the next safe point.
/// For the elevated helper the request is also forwarded over its control pipe.
#[tauri::command]
pub fn cancel_scan(state: State<'_, AppState>, helper_control: State<'_, HelperControlState>) {
    tracing::info!("scan cancellation requested");
    state.cancel_scan();
    helper_control.send(HelperControl::Cancel);
}

/// Asks the running clean job to stop at the next safe point between files/categories. The
/// current file operation and any special operation already in progress complete normally; the
/// elevated helper receives the same request over its control pipe.
#[tauri::command]
pub fn cancel_clean(state: State<'_, AppState>, helper_control: State<'_, HelperControlState>) {
    tracing::info!("clean cancellation requested");
    state.cancel_job();
    helper_control.send(HelperControl::Cancel);
}

/// Asks the running large-file scan to stop.
#[tauri::command]
pub fn cancel_large_scan(state: State<'_, AppState>) {
    if state.cancel_large_scan() {
        tracing::info!("large file scan cancellation requested");
    }
}

/// Moves the given files to the Recycle Bin (validated again, including exclusions, before each
/// move).
#[tauri::command]
pub async fn delete_large_files(
    app: AppHandle,
    paths: Vec<String>,
    exclusions: Vec<String>,
) -> Result<LargeDeleteSummary, AppError> {
    if paths.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidRequest));
    }
    let summary = tokio::task::spawn_blocking(move || {
        large_files::delete_large_files(&paths, &exclusions, &scan::real_env)
    })
    .await
    .map_err(|err| internal_error("delete task failed", err))?;
    if !summary.moved.is_empty() {
        let entry = HistoryEntry {
            timestamp: history::now_timestamp(),
            kind: HistoryKind::LargeFiles,
            bytes: summary.moved_bytes,
            categories: Vec::new(),
            files: Some(summary.moved.len() as u64),
            cancelled: false,
        };
        if let Err(err) = history::record(&paths::data_dir(), &entry) {
            tracing::warn!("cannot write history: {err}");
        }
    }
    if !summary.moved.is_empty() || !summary.failed.is_empty() {
        emit_log(
            &app,
            &format!(
                "Large files: {} moved to the Recycle Bin ({} byte(s)), {} failed",
                summary.moved.len(),
                summary.moved_bytes,
                summary.failed.len()
            ),
        );
    }
    Ok(summary)
}

/// Opens Explorer with the given file selected, or opens the folder itself.
///
/// `explorer.exe` parses its own command line and does not understand Rust's backslash-escaped
/// quotes: passing `/select,"C:\path\file.bin"` through `.arg()` made Explorer fall back to the
/// Documents folder. The switches are therefore appended to the raw command line exactly as
/// Explorer documents them.
#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), AppError> {
    let target = PathBuf::from(&path);
    if !target.is_absolute() || !target.exists() {
        return Err(AppError::with_detail(
            ErrorCode::PathNotAllowed,
            format!("path does not exist: {path}"),
        ));
    }
    let mut command = std::process::Command::new("explorer.exe");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        // Verbatim paths (`\\?\C:\…`) are not understood by Explorer: strip the prefix.
        let display = path.strip_prefix(r"\\?\").unwrap_or(&path);
        if target.is_file() {
            command.raw_arg(format!("/select,\"{display}\""));
        } else {
            command.raw_arg(format!("\"{display}\""));
        }
    }
    #[cfg(not(windows))]
    {
        command.arg(&target);
    }
    command.spawn().map_err(|err| {
        AppError::with_detail(ErrorCode::IoFailed, format!("cannot open Explorer: {err}"))
    })?;
    Ok(())
}

/// Lists registry Run entries and both Startup folders with their enabled state.
#[tauri::command]
pub async fn list_startup() -> Result<Vec<StartupEntry>, AppError> {
    tokio::task::spawn_blocking(|| startup::list_entries(&scan::real_env))
        .await
        .map_err(|err| internal_error("startup list task failed", err))
}

/// Enables or disables an existing startup entry (Task Manager semantics). User-level sources
/// are written directly; machine-wide sources go through the elevated helper (UAC).
#[tauri::command]
pub async fn set_startup_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    source: StartupSource,
    name: String,
    enabled: bool,
) -> Result<(), AppError> {
    if source.is_machine() {
        let _guard = state.begin_job()?;
        elevated::set_startup_enabled(source, name.clone(), enabled).await?;
        // The helper has no log subscriber: record machine-wide toggles in the UI log file too.
        tracing::info!(
            "startup entry {} ({source:?}) {} by the elevated helper",
            name,
            if enabled { "enabled" } else { "disabled" }
        );
    } else {
        let entry_name = name.clone();
        tokio::task::spawn_blocking(move || {
            startup::set_enabled_user(source, &entry_name, enabled, &scan::real_env)
        })
        .await
        .map_err(|err| internal_error("startup task failed", err))??;
    }
    emit_log(
        &app,
        &format!(
            "Startup entry {name} {}",
            if enabled { "enabled" } else { "disabled" }
        ),
    );
    Ok(())
}

/// Recent cleanup history, newest first.
#[tauri::command]
pub async fn get_history() -> Result<Vec<HistoryEntry>, AppError> {
    let root = paths::data_dir();
    tokio::task::spawn_blocking(move || history::load(&root))
        .await
        .map_err(|err| internal_error("history task failed", err))
}

/// Opens one of Rinse's data folders (`logs`) in Explorer.
#[tauri::command]
pub fn open_data_folder(folder: String) -> Result<(), AppError> {
    let dir = match folder.as_str() {
        "logs" => paths::logs_dir(),
        _ => {
            return Err(AppError::with_detail(
                ErrorCode::InvalidRequest,
                format!("unknown data folder: {folder}"),
            ));
        }
    };
    // The UI is not elevated: fall back to the data root when the subfolder does not exist yet.
    let target = if dir.is_dir() { dir } else { paths::data_dir() };
    std::process::Command::new("explorer.exe")
        .arg(&target)
        .spawn()
        .map_err(|err| {
            AppError::with_detail(
                ErrorCode::IoFailed,
                format!("cannot open {}: {err}", target.display()),
            )
        })?;
    Ok(())
}

/// Copies text (e.g. diagnostics) to the Windows clipboard.
#[tauri::command]
pub async fn copy_to_clipboard(text: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || clipboard::copy_text(&text))
        .await
        .map_err(|err| internal_error("clipboard task failed", err))?
}

/// Returns the persisted settings (Rust owns `settings.json`; the UI keeps no copy of its own).
#[tauri::command]
pub fn get_settings() -> Settings {
    settings::load(&paths::data_dir())
}

/// Normalizes, persists and applies settings to the running background worker, tray and timer.
#[tauri::command]
pub fn save_settings(app: AppHandle, settings: Settings) -> Result<Settings, AppError> {
    background::apply_settings(&app, settings)
}

/// Shows a deduplicated “junk found” notification and returns true when a toast was shown.
#[tauri::command]
pub fn notify_junk(app: AppHandle, bytes: u64) -> bool {
    background::notify_junk(&app, bytes)
}

/// Returns and clears a pending notification click action (`junk`, `auto_clean` or `updater`).
#[tauri::command]
pub fn take_pending_notification_action(
    background_state: State<'_, BackgroundState>,
) -> Option<String> {
    background_state.take_pending_notification_action()
}

/// Updates the tray tooltip from the last scanned byte count and remembers it for language
/// changes and window-less background ticks.
#[tauri::command]
pub fn set_tray_size(app: AppHandle, bytes: u64) {
    background::set_tray_size(&app, bytes);
}

/// Returns and clears a pending tray "Scan for junk" request made while no window existed.
#[tauri::command]
pub fn take_pending_check(background_state: State<'_, BackgroundState>) -> bool {
    background_state.take_pending_check()
}

/// Returns the last user-level scan result so a recreated window can show results immediately.
#[tauri::command]
pub fn get_last_scan(background_state: State<'_, BackgroundState>) -> Option<Vec<CategoryScan>> {
    background_state.last_scan()
}

/// Whether Rinse is registered to start at Windows sign-in for this user.
#[tauri::command]
pub fn get_autostart() -> bool {
    rinse_core::autostart::is_enabled()
}

/// Adds/updates or removes the current user's Run entry (`--minimized` when minimized is true).
#[tauri::command]
pub fn set_autostart(enabled: bool, minimized: bool) -> Result<(), AppError> {
    rinse_core::autostart::set_enabled(enabled, minimized)
}

/// Opens an https link from the allowlist in the default browser.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), AppError> {
    let parsed = url::Url::parse(&url)
        .map_err(|err| AppError::with_detail(ErrorCode::OpenUrlBlocked, err.to_string()))?;
    if parsed.scheme() != "https" {
        return Err(AppError::with_detail(
            ErrorCode::OpenUrlBlocked,
            format!("only https links are allowed: {url}"),
        ));
    }
    let host = parsed.host_str().unwrap_or("");
    if !links::host_allowed(host, links::ALLOWED_OPEN_HOSTS) {
        return Err(AppError::with_detail(
            ErrorCode::OpenUrlBlocked,
            format!("host {host} is not allowed"),
        ));
    }
    std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn()
        .map_err(|err| AppError::with_detail(ErrorCode::OpenUrlBlocked, err.to_string()))?;
    Ok(())
}
