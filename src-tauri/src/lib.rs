//! Rinse — Tauri shell around `rinse-core`.
//!
//! The UI process runs non-elevated (`asInvoker`); privileged operations (system and advanced
//! cleanup categories, changing machine-wide startup entries) are executed by the same executable
//! started in helper mode (`--helper --pipe …`) through UAC. The app lives in the system tray:
//! closing the window hides it, and periodic background checks run every few hours. All testable
//! logic lives in the `rinse-core` crate.

pub mod commands;
mod elevated;
mod tray;

pub use rinse_core::{
    autostart, categories, clean, clipboard, decode, delete, errors, exclusions, helper,
    hibernation, history, large_files, links, log, model, paths, pattern, process, recycle,
    restore_points, scan, startup, state, windows_old,
};

use tauri::Manager;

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
        .setup(move |app| {
            tray::setup(app)?;
            tray::spawn_background_timer(app.handle().clone());
            autostart::refresh_if_enabled();
            if !start_minimized {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::scan_user_junk,
            commands::scan_system_junk,
            commands::clean_junk,
            commands::scan_large_files,
            commands::cancel_large_scan,
            commands::delete_large_files,
            commands::reveal_path,
            commands::list_startup,
            commands::set_startup_enabled,
            commands::get_history,
            commands::open_data_folder,
            commands::copy_to_clipboard,
            commands::update_tray_menu,
            commands::set_tray_tooltip,
            commands::set_background_checks,
            commands::get_autostart,
            commands::set_autostart,
            commands::open_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rinse");
}
