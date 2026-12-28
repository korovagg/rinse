//! Creates the main WebView window on demand; keeping no window around while Rinse sits in the
//! tray is what lets the OS reclaim all WebView2 memory.

use tauri::{AppHandle, Manager, WebviewWindow};

pub fn create_main_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window("main") {
        return Ok(window);
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .cloned()
        .expect("main window configuration");
    tauri::WebviewWindowBuilder::from_config(app, &config)?.build()
}

pub fn show_main_window(app: &AppHandle) {
    match create_main_window(app) {
        Ok(window) => {
            crate::background::cancel_deferred_close(
                &app.state::<crate::background::BackgroundState>(),
            );
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        Err(error) => tracing::error!("cannot create main window: {error}"),
    }
}
