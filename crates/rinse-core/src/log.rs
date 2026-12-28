//! File logging. Log lines are always English and never localized.

use std::fs;
use std::path::Path;

use tracing_appender::non_blocking::WorkerGuard;

use crate::paths;

/// Rotates the log file to `<name>.1` when it grows past `max_bytes`.
pub fn rotate_if_needed(logs_dir: &Path, file_name: &str, rotated_name: &str, max_bytes: u64) {
    let log_path = logs_dir.join(file_name);
    let Ok(meta) = fs::metadata(&log_path) else {
        return;
    };
    if meta.len() < max_bytes {
        return;
    }
    let rotated = logs_dir.join(rotated_name);
    let _ = fs::remove_file(&rotated);
    let _ = fs::rename(&log_path, &rotated);
}

/// Initializes the global tracing subscriber writing to `<installation folder>\logs\rinse.log`.
/// Keep the returned guard alive for the whole process lifetime.
pub fn init() -> Option<WorkerGuard> {
    let logs_dir = paths::logs_dir();
    if let Err(err) = fs::create_dir_all(&logs_dir) {
        eprintln!(
            "rinse: cannot create log directory {}: {err}",
            logs_dir.display()
        );
        return None;
    }
    rotate_if_needed(
        &logs_dir,
        paths::LOG_FILE_NAME,
        paths::LOG_ROTATED_NAME,
        paths::LOG_ROTATE_BYTES,
    );

    let appender = tracing_appender::rolling::never(&logs_dir, paths::LOG_FILE_NAME);
    let (writer, guard) = tracing_appender::non_blocking(appender);
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let result = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(writer)
        .with_ansi(false)
        .try_init();
    if result.is_err() {
        // A subscriber was already installed (e.g. in tests); nothing else to do.
        return None;
    }
    Some(guard)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotates_large_logs_only() {
        let dir = std::env::temp_dir().join(format!("rinse-log-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        fs::write(dir.join("a.log"), b"small").unwrap();
        rotate_if_needed(&dir, "a.log", "a.log.1", 100);
        assert!(dir.join("a.log").exists());
        assert!(!dir.join("a.log.1").exists());

        fs::write(dir.join("a.log"), vec![b'x'; 101]).unwrap();
        rotate_if_needed(&dir, "a.log", "a.log.1", 100);
        assert!(!dir.join("a.log").exists());
        assert_eq!(fs::metadata(dir.join("a.log.1")).unwrap().len(), 101);

        let _ = fs::remove_dir_all(&dir);
    }
}
