//! System tray icon, close-to-tray behaviour and the background check timer.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Wry};
use tokio::sync::Notify;

use crate::errors::{AppError, ErrorCode};

pub const EVENT_TRAY_SCAN: &str = "tray-scan";
pub const EVENT_BACKGROUND_CHECK: &str = "background-check";
pub const DEFAULT_BACKGROUND_INTERVAL_SECS: u64 = 3 * 60 * 60;

/// Tray menu items whose labels are localized from Rust preferences.
pub struct TrayHandles {
    pub open: MenuItem<Wry>,
    pub scan: MenuItem<Wry>,
    pub quit: MenuItem<Wry>,
}

/// Background check settings (updated by `sync_background_prefs`; `notify` restarts the timer).
pub struct BackgroundChecks {
    pub enabled: AtomicBool,
    pub interval_secs: AtomicU64,
    pub notify: Notify,
}

impl Default for BackgroundChecks {
    fn default() -> Self {
        Self {
            enabled: AtomicBool::new(true),
            interval_secs: AtomicU64::new(DEFAULT_BACKGROUND_INTERVAL_SECS),
            notify: Notify::new(),
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    crate::window::show_main_window(app);
}

/// Updates the localized tray menu labels for the given UI language.
pub fn apply_labels(handles: &TrayHandles, language: &str) -> Result<(), AppError> {
    let (open, scan, quit) = crate::background::tray_labels(language);
    handles.open.set_text(open).map_err(|err| {
        AppError::with_detail(
            ErrorCode::Internal,
            format!("cannot update tray menu: {err}"),
        )
    })?;
    handles.scan.set_text(scan).map_err(|err| {
        AppError::with_detail(
            ErrorCode::Internal,
            format!("cannot update tray menu: {err}"),
        )
    })?;
    handles.quit.set_text(quit).map_err(|err| {
        AppError::with_detail(
            ErrorCode::Internal,
            format!("cannot update tray menu: {err}"),
        )
    })?;
    Ok(())
}

pub fn setup(app: &App, language: &str) -> tauri::Result<()> {
    let (open_label, scan_label, quit_label) = crate::background::tray_labels(language);
    let open = MenuItemBuilder::with_id("tray-open", open_label).build(app)?;
    let scan = MenuItemBuilder::with_id("tray-scan", scan_label).build(app)?;
    let quit = MenuItemBuilder::with_id("tray-quit", quit_label).build(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&open, &scan, &quit])
        .build()?;
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("Rinse")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main_window(app),
            "tray-scan" => {
                if app.get_webview_window("main").is_some() {
                    show_main_window(app);
                    let _ = app.emit(EVENT_TRAY_SCAN, ());
                } else {
                    app.state::<crate::background::BackgroundState>()
                        .request_pending_check();
                    show_main_window(app);
                }
            }
            "tray-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    app.manage(TrayHandles { open, scan, quit });
    Ok(())
}

pub fn spawn_background_timer(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let (enabled, seconds) = {
                let state = app.state::<BackgroundChecks>();
                (
                    state.enabled.load(Ordering::SeqCst),
                    state.interval_secs.load(Ordering::SeqCst),
                )
            };
            let wait = Duration::from_secs(seconds.clamp(5, 7 * 24 * 3600));
            let sleep = tokio::time::sleep(wait);
            tokio::pin!(sleep);
            let state = app.state::<BackgroundChecks>();
            tokio::select! {
                _ = &mut sleep => {
                    if enabled {
                        crate::background::trigger_scheduled_check(app.clone()).await;
                    }
                }
                _ = state.notify.notified() => {}
            }
        }
    });
}
