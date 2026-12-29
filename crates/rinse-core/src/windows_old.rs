//! `Windows.old` category: previous Windows installation folders removed after taking ownership
//! (elevated helper only). Only folders that actually exist are offered.

use std::path::PathBuf;
use std::time::Duration;

use crate::delete::{delete_dir_contents, CleanOutcome, DeleteOptions};
use crate::errors::{AppError, AppResult, ErrorCode};
use crate::hibernation::system_drive;
use crate::process;
use crate::scan::measure_dir_with_control;
use crate::state::ControlFlags;

/// Folder names on the system drive that belong to a previous Windows installation or upgrade.
pub const WINDOWS_OLD_DIRS: [&str; 3] = ["Windows.old", "$WINDOWS.~BT", "$WINDOWS.~WS"];

/// All candidate folders on the system drive (whether they exist or not).
pub fn candidate_dirs(env: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let Some(drive) = system_drive(env) else {
        return Vec::new();
    };
    WINDOWS_OLD_DIRS
        .iter()
        .map(|name| drive.join(name))
        .collect()
}

pub fn existing_dirs(env: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    candidate_dirs(env)
        .into_iter()
        .filter(|dir| {
            // A junction or symlink in place of Windows.old is never followed.
            std::fs::symlink_metadata(dir)
                .map(|meta| meta.is_dir() && !crate::delete::is_reparse(&meta))
                .unwrap_or(false)
        })
        .collect()
}

/// Total size and file count of the existing folders; `None` when there are none. Returns `None`
/// early when the scan is cancelled between entries.
pub fn query(
    env: &dyn Fn(&str) -> Option<String>,
    exclusions: &[String],
    control: &ControlFlags,
) -> Option<(u64, u64)> {
    let dirs = existing_dirs(env);
    if dirs.is_empty() {
        return None;
    }
    let mut bytes = 0u64;
    let mut files = 0u64;
    for dir in dirs {
        let (dir_bytes, dir_files, cancelled) =
            measure_dir_with_control(&dir, exclusions, &[], 0, control);
        bytes += dir_bytes;
        files += dir_files;
        if cancelled {
            return None;
        }
    }
    Some((bytes, files))
}

/// Takes ownership of the folders, grants Administrators full control and deletes them.
/// `log` receives progress lines (forwarded to the UI / helper log).
pub fn clean(
    env: &dyn Fn(&str) -> Option<String>,
    exclusions: &[String],
    log: &dyn Fn(&str),
) -> AppResult<CleanOutcome> {
    let dirs = existing_dirs(env);
    if dirs.is_empty() {
        return Ok(CleanOutcome::default());
    }
    let mut outcome = CleanOutcome::default();
    let mut remaining = 0u64;
    for dir in dirs {
        let path = dir.to_string_lossy().into_owned();
        log(&format!("taking ownership of {path}"));
        if let Err(err) = process::run_hidden("takeown.exe", &["/F", &path, "/R", "/A", "/D", "Y"])
        {
            tracing::warn!("takeown.exe could not be started for {path}: {err}");
        }
        log(&format!("granting access to {path}"));
        if let Err(err) = process::run_hidden(
            "icacls.exe",
            &[&path, "/grant", "*S-1-5-32-544:F", "/T", "/C", "/Q"],
        ) {
            tracing::warn!("icacls.exe could not be started for {path}: {err}");
        }
        log(&format!("deleting {path}"));
        let options = DeleteOptions {
            exclusions,
            min_age: Duration::ZERO,
            skip_name_parts: &[],
            // Deleting a previous Windows installation is one dangerous operation: finish it
            // once started, never pause or cancel mid-way.
            cancel: None,
        };
        outcome.add(delete_dir_contents(&dir, &options));
        if dir.is_dir() {
            let _ = std::fs::remove_dir(&dir);
        }
        if dir.is_dir() {
            remaining += 1;
            tracing::warn!("{} is still present after deletion", dir.display());
        } else {
            log(&format!("removed {path}"));
        }
    }
    if remaining > 0 {
        outcome.skipped_files += remaining;
        if outcome.deleted_files == 0 && outcome.freed_bytes == 0 {
            return Err(AppError::with_detail(
                ErrorCode::WindowsOldFailed,
                format!("{remaining} folder(s) could not be removed"),
            ));
        }
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_of(value: Option<&str>) -> impl Fn(&str) -> Option<String> + '_ {
        move |name: &str| {
            if name.eq_ignore_ascii_case("SystemDrive") {
                value.map(str::to_string)
            } else {
                None
            }
        }
    }

    #[test]
    fn candidates_live_on_the_system_drive() {
        let dirs = candidate_dirs(&env_of(Some("C:")));
        assert_eq!(
            dirs,
            vec![
                PathBuf::from(r"C:\Windows.old"),
                PathBuf::from(r"C:\$WINDOWS.~BT"),
                PathBuf::from(r"C:\$WINDOWS.~WS"),
            ]
        );
        assert!(candidate_dirs(&env_of(None)).is_empty());
    }
}
