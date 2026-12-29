//! Rinse — Tauri shell around `rinse-core`.
//!
//! The UI process runs non-elevated (`asInvoker`); privileged operations (system and advanced
//! cleanup categories, changing machine-wide startup entries) are executed by the same executable
//! started in helper mode (`--helper --pipe …`) through UAC. The app lives in the system tray:
//! closing the window destroys it so WebView2 is released, and background checks/tray actions keep
//! working in the lightweight native process. All testable logic lives in the `rinse-core` crate.

mod background;
pub mod commands;
mod elevated;
mod tray;
mod window;

pub use rinse_core::{
    autostart, categories, clean, clipboard, decode, delete, errors, exclusions, helper,
    hibernation, history, large_files, links, log, model, notifications, paths, pattern, process,
    recycle, restore_points, scan, settings, startup, state, windows_old,
};

use std::sync::atomic::Ordering;

use tauri::Manager;
use tauri_plugin_notification::NotificationExt;

use crate::state::AppState;

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--helper") {
        let pipe = args
            .iter()
            .position(|arg| arg == "--pipe")
            .and_then(|index| args.get(index + 1))
            .cloned()
            .unwrap_or_default();
        if pipe.is_empty() {
            eprintln!("rinse helper: missing --pipe");
            std::process::exit(2);
        }
        elevated::run_helper(&pipe);
    }

    let _log_guard = log::init();
    tracing::info!("Rinse {} starting", env!("CARGO_PKG_VERSION"));

    let start_minimized = args.iter().any(|arg| arg == autostart::MINIMIZED_ARG);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .manage(tray::BackgroundChecks::default())
        .manage(elevated::HelperControlState::default())
        .setup(move |app| {
            let settings_now = settings::load(&paths::data_dir());
            let language = settings_now.effective_language();
            {
                let checks = app.state::<tray::BackgroundChecks>();
                checks
                    .enabled
                    .store(settings_now.background_checks, Ordering::SeqCst);
                checks.interval_secs.store(
                    background::background_interval_secs(settings_now.background_interval_hours),
                    Ordering::SeqCst,
                );
            }
            tray::setup(app, &language)?;
            app.manage(background::BackgroundState::new(settings_now.clone()));

            // Clicking a toast brings up the window; `kind` tells the UI whether to open the
            // "What's new" dialog for an app update.
            let handle = app.handle().clone();
            let _ = app.notification().on_action(move |action| {
                if action.action_id() != "tap" {
                    return;
                }
                let kind = action
                    .notification()
                    .and_then(|notification| notification.extra().get("kind"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("junk")
                    .to_string();
                background::handle_notification_action(&handle, &kind);
            });

            tray::spawn_background_timer(app.handle().clone());
            autostart::refresh_if_enabled();
            if start_minimized {
                background::spawn_startup_checks(app.handle().clone(), &settings_now);
            } else {
                window::show_main_window(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let app = window.app_handle();
                if app.state::<AppState>().is_busy() {
                    // Never tear down the UI while a scan or a clean job is still using it;
                    // hide now and let the watcher destroy the window once the work finishes.
                    let _ = window.hide();
                    if background::request_deferred_close(
                        &app.state::<background::BackgroundState>(),
                    ) {
                        tauri::async_runtime::spawn(background::destroy_after_busy(app.clone()));
                    }
                } else {
                    background::cancel_deferred_close(&app.state::<background::BackgroundState>());
                    let _ = window.destroy();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::scan_user_junk,
            commands::scan_system_junk,
            commands::clean_junk,
            commands::cancel_scan,
            commands::cancel_clean,
            commands::scan_large_files,
            commands::cancel_large_scan,
            commands::delete_large_files,
            commands::reveal_path,
            commands::list_startup,
            commands::set_startup_enabled,
            commands::get_history,
            commands::open_data_folder,
            commands::copy_to_clipboard,
            commands::get_settings,
            commands::save_settings,
            commands::notify_junk,
            commands::take_pending_notification_action,
            commands::set_tray_size,
            commands::take_pending_check,
            commands::get_last_scan,
            commands::get_autostart,
            commands::set_autostart,
            commands::open_url
        ])
        .build(tauri::generate_context!())
        .expect("error while building Rinse")
        .run(|_app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
                if code.is_none() {
                    // Closing the last window only sends Rinse to the tray; it stays alive for
                    // background checks until the tray "Quit" item asks for an explicit exit.
                    api.prevent_exit();
                }
            }
        });
}
