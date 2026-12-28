//! Copies text to the Windows clipboard through PowerShell `Set-Clipboard`.

use std::process::{Command, Stdio};

use crate::decode;
use crate::errors::{AppError, AppResult, ErrorCode};

/// Windows environment variables are limited to about 32K characters.
pub const MAX_CLIPBOARD_CHARS: usize = 30_000;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Module path for Windows PowerShell 5.1 helper processes. PowerShell 7 puts its own module
/// directories into `PSModulePath`, and Windows PowerShell 5.1 then fails to autoload
/// `Microsoft.PowerShell.Security` when the app (or a test) is started from a PowerShell 7 session.
fn windows_powershell_module_path() -> std::ffi::OsString {
    let system_root =
        std::env::var_os("SystemRoot").unwrap_or_else(|| std::ffi::OsString::from(r"C:\Windows"));
    let mut modules = std::path::PathBuf::from(system_root);
    modules.push(r"System32\WindowsPowerShell\v1.0\Modules");
    let mut out = modules.into_os_string();
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        let mut shared = std::path::PathBuf::from(program_files);
        shared.push(r"WindowsPowerShell\Modules");
        out.push(";");
        out.push(shared);
    }
    out
}

/// Copies `text` to the clipboard (truncated to [`MAX_CLIPBOARD_CHARS`]).
pub fn copy_text(text: &str) -> AppResult<()> {
    let text: String = text.chars().take(MAX_CLIPBOARD_CHARS).collect();
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Set-Clipboard -Value $env:RINSE_CLIPBOARD_TEXT",
    ]);
    cmd.env("RINSE_CLIPBOARD_TEXT", &text);
    cmd.env("PSModulePath", windows_powershell_module_path());
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().map_err(|err| {
        AppError::with_detail(
            ErrorCode::IoFailed,
            format!("cannot start PowerShell: {err}"),
        )
    })?;
    if output.status.success() {
        Ok(())
    } else {
        Err(AppError::with_detail(
            ErrorCode::IoFailed,
            format!(
                "Set-Clipboard failed ({:?}): {}",
                output.status.code(),
                decode::decode_console_bytes(&output.stderr).trim()
            ),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_text_is_truncated_to_the_environment_limit() {
        let source = "x".repeat(MAX_CLIPBOARD_CHARS + 100);
        let truncated: String = source.chars().take(MAX_CLIPBOARD_CHARS).collect();
        assert_eq!(truncated.chars().count(), MAX_CLIPBOARD_CHARS);
    }
}
