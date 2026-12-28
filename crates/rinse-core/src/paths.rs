//! Filesystem locations. Everything Rinse writes (logs, history) lives in the folder the program
//! is installed in (`C:\Program Files\Rinse\…` for the installed app). `RINSE_DATA_DIR` overrides
//! the root for development and tests.

use std::path::{Path, PathBuf};

pub const LOG_FILE_NAME: &str = "rinse.log";
pub const LOG_ROTATED_NAME: &str = "rinse.log.1";
/// Size at which the log is rotated on startup.
pub const LOG_ROTATE_BYTES: u64 = 5 * 1024 * 1024;

/// The folder that contains the running executable (the installation folder).
pub fn exe_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.parent().map(Path::to_path_buf)
}

/// Root folder for logs and history: the installation folder (next to the exe), unless
/// `RINSE_DATA_DIR` is set.
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("RINSE_DATA_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir);
        }
    }
    exe_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn logs_dir() -> PathBuf {
    data_dir().join("logs")
}

pub fn ensure_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_live_under_the_data_dir() {
        let root = data_dir();
        assert!(logs_dir().starts_with(&root));
        assert_eq!(logs_dir().file_name().unwrap(), "logs");
    }

    #[test]
    fn data_dir_defaults_to_the_folder_with_the_executable() {
        // Note: tests run in parallel; only assert the default when no override is set.
        if std::env::var_os("RINSE_DATA_DIR").is_none() {
            let expected = std::env::current_exe()
                .expect("current exe")
                .parent()
                .expect("exe parent")
                .to_path_buf();
            assert_eq!(data_dir(), expected);
            assert_eq!(exe_dir().as_deref(), Some(expected.as_path()));
        }
    }
}
