//! Autostart at Windows sign-in: a per-user `HKCU\...\Run` entry that launches the UI with
//! `--minimized` when the user wants Rinse to start in the tray.

use std::path::Path;

use crate::errors::{AppError, AppResult, ErrorCode};

pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const VALUE_NAME: &str = "Rinse";
pub const MINIMIZED_ARG: &str = "--minimized";

/// Command line stored in the Run key: the executable, optionally with `--minimized`.
pub fn command_line(exe: &Path, minimized: bool) -> String {
    let exe = exe.display();
    if minimized {
        format!("\"{exe}\" {MINIMIZED_ARG}")
    } else {
        format!("\"{exe}\"")
    }
}

/// True when a stored command line starts the app minimized to the tray.
pub fn uses_minimized(value: &str) -> bool {
    value
        .split_whitespace()
        .any(|token| token.trim_matches('"').eq_ignore_ascii_case(MINIMIZED_ARG))
}

/// Whether the current user has Rinse enabled at sign-in.
pub fn is_enabled() -> bool {
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
        use winreg::RegKey;
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(RUN_KEY, KEY_READ)
            .ok()
            .and_then(|key| key.get_value::<String, _>(VALUE_NAME).ok())
            .is_some()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Adds, updates or removes the current user's Run entry.
pub fn set_enabled(enabled: bool, minimized: bool) -> AppResult<()> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu.create_subkey(RUN_KEY).map_err(|err| {
            AppError::with_detail(
                ErrorCode::AutostartFailed,
                format!("cannot open HKCU\\{RUN_KEY}: {err}"),
            )
        })?;
        if enabled {
            let exe = std::env::current_exe().map_err(|err| {
                AppError::with_detail(
                    ErrorCode::AutostartFailed,
                    format!("cannot resolve the application path: {err}"),
                )
            })?;
            key.set_value(VALUE_NAME, &command_line(&exe, minimized))
                .map_err(|err| {
                    AppError::with_detail(
                        ErrorCode::AutostartFailed,
                        format!("cannot write the startup entry: {err}"),
                    )
                })?;
        } else {
            match key.delete_value(VALUE_NAME) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    return Err(AppError::with_detail(
                        ErrorCode::AutostartFailed,
                        format!("cannot remove the startup entry: {err}"),
                    ));
                }
            }
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (enabled, minimized);
        Err(AppError::new(ErrorCode::AutostartFailed))
    }
}

/// Rewrites an existing startup entry so it points at the current executable (for example after
/// the app was moved or reinstalled), preserving the minimized flag.
pub fn refresh_if_enabled() {
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let Ok(key) = hkcu.open_subkey_with_flags(RUN_KEY, KEY_READ | KEY_SET_VALUE) else {
            return;
        };
        let Ok(existing) = key.get_value::<String, _>(VALUE_NAME) else {
            return;
        };
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let command = command_line(&exe, uses_minimized(&existing));
        if existing != command {
            if let Err(err) = key.set_value(VALUE_NAME, &command) {
                tracing::warn!("cannot refresh the autostart entry: {err}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_line_quotes_the_executable_and_adds_the_flag() {
        let exe = Path::new(r"C:\Program Files\Rinse\rinse.exe");
        assert_eq!(
            command_line(exe, false),
            r#""C:\Program Files\Rinse\rinse.exe""#
        );
        assert_eq!(
            command_line(exe, true),
            r#""C:\Program Files\Rinse\rinse.exe" --minimized"#
        );
    }

    #[test]
    fn detects_the_minimized_flag() {
        assert!(uses_minimized(
            r#""C:\Program Files\Rinse\rinse.exe" --minimized"#
        ));
        assert!(!uses_minimized(r#""C:\Program Files\Rinse\rinse.exe""#));
    }
}
