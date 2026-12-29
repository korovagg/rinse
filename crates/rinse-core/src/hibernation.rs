//! Hibernation file category: measures `hiberfil.sys` and removes it with `powercfg /h off`.

use std::path::PathBuf;

use crate::delete::CleanOutcome;
use crate::errors::{AppError, AppResult, ErrorCode};
use crate::process;

pub const HIBERFIL_NAME: &str = "hiberfil.sys";

/// The system drive root (`C:\`) from `%SystemDrive%`, falling back to the drive of
/// `%SystemRoot%`.
pub fn system_drive(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    if let Some(drive) = env("SystemDrive") {
        let trimmed = drive.trim().trim_end_matches('\\');
        let bytes = trimmed.as_bytes();
        if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return Some(PathBuf::from(format!("{trimmed}\\")));
        }
    }
    let root = env("SystemRoot")?;
    let bytes = root.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Some(PathBuf::from(format!("{}\\", &root[..2])));
    }
    None
}

pub fn hiberfil_path(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    system_drive(env).map(|drive| drive.join(HIBERFIL_NAME))
}

/// Size of `hiberfil.sys` when hibernation is enabled; `None` hides the category.
pub fn query(env: &dyn Fn(&str) -> Option<String>) -> Option<u64> {
    let path = hiberfil_path(env)?;
    std::fs::metadata(&path)
        .ok()
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len())
}

/// Runs `powercfg /h off` (elevated helper only). Returns the space freed when the file is gone.
pub fn clean(env: &dyn Fn(&str) -> Option<String>) -> AppResult<CleanOutcome> {
    let Some(path) = hiberfil_path(env) else {
        return Err(AppError::with_detail(
            ErrorCode::HibernationFailed,
            "the system drive could not be determined",
        ));
    };
    let before = std::fs::metadata(&path)
        .ok()
        .map(|meta| meta.len())
        .unwrap_or(0);
    let output = process::run_hidden("powercfg.exe", &["/h", "off"]).map_err(|err| {
        AppError::with_detail(
            ErrorCode::HibernationFailed,
            format!("cannot start powercfg.exe: {err}"),
        )
    })?;
    if !output.success {
        return Err(AppError::with_detail(
            ErrorCode::HibernationFailed,
            output.failure_detail("powercfg.exe"),
        ));
    }
    match std::fs::metadata(&path).ok().map(|meta| meta.len()) {
        None => Ok(CleanOutcome {
            freed_bytes: before,
            deleted_files: u64::from(before > 0),
            skipped_files: 0,
            cancelled: false,
        }),
        Some(_) => Ok(CleanOutcome {
            freed_bytes: 0,
            deleted_files: 0,
            skipped_files: 1,
            cancelled: false,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_of<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |name: &str| {
            pairs
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| (*value).to_string())
        }
    }

    #[test]
    fn system_drive_prefers_systemdrive_and_falls_back_to_systemroot() {
        assert_eq!(
            system_drive(&env_of(&[("SystemDrive", "D:")])),
            Some(PathBuf::from(r"D:\"))
        );
        assert_eq!(
            system_drive(&env_of(&[
                ("SystemDrive", r"D:\"),
                ("SystemRoot", r"C:\Windows")
            ])),
            Some(PathBuf::from(r"D:\"))
        );
        assert_eq!(
            system_drive(&env_of(&[("SystemRoot", r"C:\Windows")])),
            Some(PathBuf::from(r"C:\"))
        );
        assert_eq!(system_drive(&env_of(&[("SystemDrive", "garbage")])), None);
        assert_eq!(system_drive(&env_of(&[])), None);
    }

    #[test]
    fn hiberfil_path_joins_the_system_drive() {
        let env = env_of(&[("SystemDrive", "C:")]);
        assert_eq!(hiberfil_path(&env), Some(PathBuf::from(r"C:\hiberfil.sys")));
    }
}
