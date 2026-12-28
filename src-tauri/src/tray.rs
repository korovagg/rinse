//! System tray icon, close-to-tray behaviour and the background check timer.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Wry};
use tokio::sync::Notify;

pub const EVENT_TRAY_SCAN: &str = "tray-scan";
pub const EVENT_BACKGROUND_CHECK: &str = "background-check";
pub const DEFAULT_BACKGROUND_INTERVAL_SECS: u64 = 3 * 60 * 60;

/// Tray menu items whose labels are localized by the frontend.
pub struct TrayHandles {
    pub open: MenuItem<Wry>,
    pub scan: MenuItem<Wry>,
    pub quit: MenuItem<Wry>,
}

/// Background check settings (updated from the frontend; `notify` restarts the timer).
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
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn setup(app: &App) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id("tray-open", "Open Rinse").build(app)?;
    let scan = MenuItemBuilder::with_id("tray-scan", "Scan for junk").build(app)?;
    let quit = MenuItemBuilder::with_id("tray-quit", "Quit Rinse").build(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&open, &scan, &quit])
        .build()?;
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("Rinse")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main_window(app),
            "tray-scan" => {
                show_main_window(app);
                let _ = app.emit(EVENT_TRAY_SCAN, ());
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
                        let _ = app.emit(EVENT_BACKGROUND_CHECK, ());
                    }
                }
                _ = state.notify.notified() => {}
            }
        }
    });
}
