//! Startup entries: registry `Run` keys, the two Startup folders and the enabled/disabled state
//! stored in `Explorer\StartupApproved` (the same mechanism Task Manager uses). Rinse never
//! deletes entries — it only writes the approval blob, exactly like Task Manager's switches.
//!
//! Blob layout (12 bytes, REG_BINARY): byte 0 is the state — even (0x02, 0x06, …) = enabled,
//! odd (0x01, 0x03, …) = disabled; bytes 4..12 hold the FILETIME of disabling (zero when
//! enabled). A missing value means enabled. Rinse writes `02 00…` to enable and
//! `03 00 00 00 + FILETIME` to disable.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::errors::{AppError, AppResult, ErrorCode};
use crate::model::{StartupEntry, StartupSource};

pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const RUN_KEY_WOW64: &str = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run";
pub const APPROVED_RUN: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
pub const APPROVED_RUN32: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32";
pub const APPROVED_FOLDER: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder";

const STARTUP_FOLDER: &str = r"Microsoft\Windows\Start Menu\Programs\Startup";

/// Seconds between 1601-01-01 (FILETIME epoch) and 1970-01-01 (Unix epoch).
const FILETIME_UNIX_EPOCH_OFFSET: u64 = 11_644_473_600;

/// Order in which sources are listed.
pub const ALL_SOURCES: [StartupSource; 6] = [
    StartupSource::HkcuRun,
    StartupSource::HkcuRun32,
    StartupSource::UserStartupFolder,
    StartupSource::HklmRun,
    StartupSource::HklmRun32,
    StartupSource::MachineStartupFolder,
];

/// Returns whether a StartupApproved value enables the entry. Missing or empty values mean
/// enabled; even first bytes (0x02, 0x04, 0x06, 0x08) mean enabled, odd ones (0x01, 0x03, 0x07,
/// 0x09) mean disabled.
pub fn is_enabled_blob(blob: Option<&[u8]>) -> bool {
    match blob {
        Some(bytes) if !bytes.is_empty() => bytes[0] & 1 == 0,
        _ => true,
    }
}

/// The value Task Manager writes when an entry is enabled.
pub fn enabled_blob() -> [u8; 12] {
    [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
}

/// The value Task Manager writes when an entry is disabled: `03 00 00 00` + FILETIME (LE).
pub fn disabled_blob(filetime: u64) -> [u8; 12] {
    let mut blob = [0u8; 12];
    blob[0] = 0x03;
    blob[4..12].copy_from_slice(&filetime.to_le_bytes());
    blob
}

/// Converts Unix seconds to a Windows FILETIME (100 ns ticks since 1601-01-01 UTC).
pub fn unix_to_filetime(unix_seconds: u64) -> u64 {
    unix_seconds
        .saturating_add(FILETIME_UNIX_EPOCH_OFFSET)
        .saturating_mul(10_000_000)
}

/// Converts a `SystemTime` to a Windows FILETIME.
pub fn system_time_to_filetime(time: SystemTime) -> u64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => {
            unix_to_filetime(duration.as_secs()) + u64::from(duration.subsec_nanos() / 100)
        }
        Err(_) => 0,
    }
}

/// Extracts the executable path from a Run command line (used for display only). Quoted paths
/// end at the closing quote; unquoted ones end at `.exe`; `%VAR%` references are expanded.
pub fn parse_executable(command: &str, env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }
    let raw = if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        rest[..end].to_string()
    } else {
        let lower = trimmed.to_ascii_lowercase();
        let exe_end = lower.find(".exe")? + 4;
        trimmed[..exe_end].trim().to_string()
    };
    let expanded = crate::pattern::expand_env(&raw, env).unwrap_or(raw);
    let expanded = expanded.trim().trim_matches('"').to_string();
    if expanded.is_empty() {
        None
    } else {
        Some(expanded)
    }
}

/// Registry location of the Run key that holds the entries of a registry source:
/// `(key path, machine-wide hive)`.
pub fn registry_location(source: StartupSource) -> Option<(&'static str, bool)> {
    match source {
        StartupSource::HkcuRun => Some((RUN_KEY, false)),
        StartupSource::HkcuRun32 => Some((RUN_KEY_WOW64, false)),
        StartupSource::HklmRun => Some((RUN_KEY, true)),
        StartupSource::HklmRun32 => Some((RUN_KEY_WOW64, true)),
        StartupSource::UserStartupFolder | StartupSource::MachineStartupFolder => None,
    }
}

/// StartupApproved key that stores the state of a source: `(key path, machine-wide hive)`.
pub fn approved_location(source: StartupSource) -> (&'static str, bool) {
    match source {
        StartupSource::HkcuRun => (APPROVED_RUN, false),
        StartupSource::HkcuRun32 => (APPROVED_RUN32, false),
        StartupSource::HklmRun => (APPROVED_RUN, true),
        StartupSource::HklmRun32 => (APPROVED_RUN32, true),
        StartupSource::UserStartupFolder => (APPROVED_FOLDER, false),
        StartupSource::MachineStartupFolder => (APPROVED_FOLDER, true),
    }
}

/// Folder path of a Startup folder source.
pub fn startup_folder_path(
    source: StartupSource,
    env: &dyn Fn(&str) -> Option<String>,
) -> Option<PathBuf> {
    match source {
        StartupSource::UserStartupFolder => {
            env("APPDATA").map(|base| PathBuf::from(base).join(STARTUP_FOLDER))
        }
        StartupSource::MachineStartupFolder => {
            env("PROGRAMDATA").map(|base| PathBuf::from(base).join(STARTUP_FOLDER))
        }
        _ => None,
    }
}

fn valid_entry_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 260
        && !name.contains(['\\', '/', '\0'])
        && name != "."
        && name != ".."
}

#[cfg(windows)]
mod imp {
    use std::borrow::Cow;
    use std::path::Path;

    use winreg::enums::{RegType, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::types::FromRegValue;
    use winreg::{RegKey, RegValue};

    use super::{
        approved_location, is_enabled_blob, parse_executable, registry_location,
        startup_folder_path, valid_entry_name, StartupEntry, StartupSource,
    };
    use crate::delete::{file_attributes, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM};
    use crate::errors::{AppError, AppResult, ErrorCode};

    fn hive(machine: bool) -> RegKey {
        if machine {
            RegKey::predef(HKEY_LOCAL_MACHINE)
        } else {
            RegKey::predef(HKEY_CURRENT_USER)
        }
    }

    fn approved_blob(source: StartupSource, name: &str) -> Option<Vec<u8>> {
        let (path, machine) = approved_location(source);
        let key = hive(machine).open_subkey_with_flags(path, KEY_READ).ok()?;
        let value = key.get_raw_value(name).ok()?;
        Some(value.bytes.into_owned())
    }

    fn registry_entries(
        source: StartupSource,
        env: &dyn Fn(&str) -> Option<String>,
        out: &mut Vec<StartupEntry>,
    ) {
        let Some((run_key, machine)) = registry_location(source) else {
            return;
        };
        let Ok(key) = hive(machine).open_subkey_with_flags(run_key, KEY_READ) else {
            return;
        };
        let mut entries = Vec::new();
        for (name, raw) in key.enum_values().flatten() {
            if name.is_empty() {
                continue;
            }
            let command = match String::from_reg_value(&raw) {
                Ok(command) => command.trim_end_matches('\0').trim().to_string(),
                Err(_) => continue, // not a REG_SZ / REG_EXPAND_SZ value
            };
            if command.is_empty() {
                continue;
            }
            let enabled = is_enabled_blob(approved_blob(source, &name).as_deref());
            entries.push(StartupEntry {
                source,
                executable: parse_executable(&command, env),
                name,
                command,
                enabled,
            });
        }
        entries.sort_by_key(|entry| entry.name.to_lowercase());
        out.extend(entries);
    }

    fn folder_entries(
        source: StartupSource,
        env: &dyn Fn(&str) -> Option<String>,
        out: &mut Vec<StartupEntry>,
    ) {
        let Some(dir) = startup_folder_path(source, env) else {
            return;
        };
        let Ok(read) = std::fs::read_dir(&dir) else {
            return;
        };
        let mut entries = Vec::new();
        for entry in read.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.eq_ignore_ascii_case("desktop.ini") {
                continue;
            }
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let attrs = file_attributes(&meta);
            if attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
                == (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
            {
                continue;
            }
            let command = path.to_string_lossy().into_owned();
            let enabled = is_enabled_blob(approved_blob(source, &name).as_deref());
            entries.push(StartupEntry {
                source,
                executable: parse_executable(&command, env),
                name,
                command,
                enabled,
            });
        }
        entries.sort_by_key(|entry| entry.name.to_lowercase());
        out.extend(entries);
    }

    /// Lists startup entries of all sources in [`super::ALL_SOURCES`] order. Unreadable sources
    /// are skipped (and logged); a missing key simply has no entries.
    pub fn list(env: &dyn Fn(&str) -> Option<String>) -> Vec<StartupEntry> {
        let mut out = Vec::new();
        for source in super::ALL_SOURCES {
            if source.is_folder() {
                folder_entries(source, env, &mut out);
            } else {
                registry_entries(source, env, &mut out);
            }
        }
        out
    }

    /// Writes the StartupApproved value for an existing entry. The Run value and the files in
    /// Startup folders are never modified.
    pub fn set_enabled(
        source: StartupSource,
        name: &str,
        enabled: bool,
        env: &dyn Fn(&str) -> Option<String>,
        now_filetime: u64,
    ) -> AppResult<()> {
        if !valid_entry_name(name) {
            return Err(AppError::with_detail(
                ErrorCode::StartupEntryNotFound,
                "invalid startup entry name",
            ));
        }
        // The entry must exist: never write approval state for arbitrary value names.
        if let Some((run_key, machine)) = registry_location(source) {
            let key = hive(machine)
                .open_subkey_with_flags(run_key, KEY_READ)
                .map_err(|err| {
                    AppError::with_detail(
                        ErrorCode::StartupEntryNotFound,
                        format!("cannot open {run_key}: {err}"),
                    )
                })?;
            if key.get_raw_value(name).is_err() {
                return Err(AppError::with_detail(
                    ErrorCode::StartupEntryNotFound,
                    format!("startup entry {name} was not found in {run_key}"),
                ));
            }
        } else {
            let dir = startup_folder_path(source, env).ok_or_else(|| {
                AppError::with_detail(
                    ErrorCode::StartupWriteFailed,
                    "the Startup folder path is unknown",
                )
            })?;
            if !Path::new(&dir.join(name)).is_file() {
                return Err(AppError::with_detail(
                    ErrorCode::StartupEntryNotFound,
                    format!("startup item {name} was not found"),
                ));
            }
        }

        let (path, machine) = approved_location(source);
        let (key, _) = hive(machine).create_subkey(path).map_err(|err| {
            AppError::with_detail(
                ErrorCode::StartupWriteFailed,
                format!(
                    "cannot open HK{}:\\{path}: {err}",
                    if machine { "LM" } else { "CU" }
                ),
            )
        })?;
        let blob = if enabled {
            super::enabled_blob().to_vec()
        } else {
            super::disabled_blob(now_filetime).to_vec()
        };
        let value = RegValue {
            bytes: Cow::Owned(blob),
            vtype: RegType::REG_BINARY,
        };
        key.set_raw_value(name, &value).map_err(|err| {
            AppError::with_detail(
                ErrorCode::StartupWriteFailed,
                format!("cannot write the startup state: {err}"),
            )
        })?;
        tracing::info!(
            "startup entry {} ({source:?}) {}",
            name,
            if enabled { "enabled" } else { "disabled" }
        );
        Ok(())
    }
}

/// Lists startup entries (registry Run keys and both Startup folders).
pub fn list_entries(env: &dyn Fn(&str) -> Option<String>) -> Vec<StartupEntry> {
    #[cfg(windows)]
    {
        imp::list(env)
    }
    #[cfg(not(windows))]
    {
        let _ = env;
        Vec::new()
    }
}

/// Writes the StartupApproved state for an existing entry. Machine-wide sources require the
/// elevated helper; the UI process must use [`set_enabled_user`].
pub fn set_enabled(
    source: StartupSource,
    name: &str,
    enabled: bool,
    env: &dyn Fn(&str) -> Option<String>,
) -> AppResult<()> {
    #[cfg(windows)]
    {
        imp::set_enabled(
            source,
            name,
            enabled,
            env,
            system_time_to_filetime(SystemTime::now()),
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (source, name, enabled, env);
        Err(AppError::new(ErrorCode::StartupWriteFailed))
    }
}

/// Same as [`set_enabled`], but refuses machine-wide sources (they need elevation).
pub fn set_enabled_user(
    source: StartupSource,
    name: &str,
    enabled: bool,
    env: &dyn Fn(&str) -> Option<String>,
) -> AppResult<()> {
    if source.is_machine() {
        return Err(AppError::with_detail(
            ErrorCode::StartupWriteFailed,
            "machine-wide startup entries require administrator rights",
        ));
    }
    set_enabled(source, name, enabled, env)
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
    fn decodes_the_approval_blob() {
        assert!(is_enabled_blob(None));
        assert!(is_enabled_blob(Some(&[])));
        assert!(is_enabled_blob(Some(&[
            0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(is_enabled_blob(Some(&[
            0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(is_enabled_blob(Some(&[0x04, 0])));
        assert!(!is_enabled_blob(Some(&[
            0x03, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8
        ])));
        assert!(!is_enabled_blob(Some(&[
            0x01, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8
        ])));
        assert!(!is_enabled_blob(Some(&[
            0x09, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
    }

    #[test]
    fn builds_the_blobs_task_manager_writes() {
        assert_eq!(enabled_blob(), [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        let blob = disabled_blob(0x01DD_556A_72AF_C880);
        assert_eq!(blob[0], 0x03);
        assert_eq!(&blob[4..12], &0x01DD_556A_72AF_C880u64.to_le_bytes());
        assert_eq!(blob.len(), 12);
    }

    #[test]
    fn converts_unix_time_to_filetime() {
        assert_eq!(unix_to_filetime(0), 116_444_736_000_000_000);
        assert_eq!(unix_to_filetime(1), 116_444_736_010_000_000);
        assert_eq!(system_time_to_filetime(UNIX_EPOCH), 116_444_736_000_000_000);
        assert_eq!(
            system_time_to_filetime(UNIX_EPOCH + std::time::Duration::from_millis(1500)),
            116_444_736_000_000_000 + 15_000_000
        );
    }

    #[test]
    fn parses_executables_from_run_commands() {
        let env = env_of(&[("SystemRoot", r"C:\Windows")]);
        assert_eq!(
            parse_executable(r#""C:\Program Files\App\app.exe" --minimized"#, &env).as_deref(),
            Some(r"C:\Program Files\App\app.exe")
        );
        assert_eq!(
            parse_executable(r"C:\Tools\agent.exe -silent --flag", &env).as_deref(),
            Some(r"C:\Tools\agent.exe")
        );
        assert_eq!(
            parse_executable(r"C:\PROGRAM FILES\X\Y.EXE", &env).as_deref(),
            Some(r"C:\PROGRAM FILES\X\Y.EXE")
        );
        assert_eq!(
            parse_executable(
                r"%SystemRoot%\System32\rundll32.exe shell32.dll,Control_RunDLL",
                &env
            )
            .as_deref(),
            Some(r"C:\Windows\System32\rundll32.exe")
        );
        assert_eq!(parse_executable("cmd /c start app", &env), None);
        assert_eq!(parse_executable(r#""C:\unbalanced.exe --x"#, &env), None);
        assert_eq!(parse_executable("   ", &env), None);
    }

    #[test]
    fn maps_sources_to_registry_and_approval_keys() {
        assert_eq!(
            registry_location(StartupSource::HkcuRun),
            Some((RUN_KEY, false))
        );
        assert_eq!(
            registry_location(StartupSource::HklmRun32),
            Some((RUN_KEY_WOW64, true))
        );
        assert_eq!(registry_location(StartupSource::UserStartupFolder), None);
        assert_eq!(
            approved_location(StartupSource::HklmRun32),
            (APPROVED_RUN32, true)
        );
        assert_eq!(
            approved_location(StartupSource::UserStartupFolder),
            (APPROVED_FOLDER, false)
        );
        assert_eq!(
            approved_location(StartupSource::MachineStartupFolder),
            (APPROVED_FOLDER, true)
        );
        assert!(StartupSource::HklmRun.is_machine());
        assert!(!StartupSource::HkcuRun.is_machine());
        assert!(StartupSource::UserStartupFolder.is_folder());
    }

    #[test]
    fn startup_folders_come_from_the_environment() {
        let env = env_of(&[
            ("APPDATA", r"C:\Users\me\AppData\Roaming"),
            ("PROGRAMDATA", r"C:\ProgramData"),
        ]);
        assert_eq!(
            startup_folder_path(StartupSource::UserStartupFolder, &env),
            Some(PathBuf::from(
                r"C:\Users\me\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup"
            ))
        );
        assert_eq!(
            startup_folder_path(StartupSource::MachineStartupFolder, &env),
            Some(PathBuf::from(
                r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Startup"
            ))
        );
        assert_eq!(startup_folder_path(StartupSource::HkcuRun, &env), None);
    }

    #[test]
    fn user_scope_helper_refuses_machine_sources() {
        let env = env_of(&[]);
        let err = set_enabled_user(StartupSource::HklmRun, "Anything", false, &env).unwrap_err();
        assert_eq!(err.code, ErrorCode::StartupWriteFailed);
    }

    #[cfg(windows)]
    #[test]
    fn rejects_invalid_entry_names() {
        let env = env_of(&[]);
        for bad in ["", r"..\evil", "a/b", "a\\b"] {
            let err = set_enabled(StartupSource::HkcuRun, bad, false, &env).unwrap_err();
            assert_eq!(err.code, ErrorCode::StartupEntryNotFound, "{bad:?}");
        }
        // A valid-looking name that does not exist in the Run key is refused too.
        let err = set_enabled(
            StartupSource::HkcuRun,
            "Rinse Test Entry That Does Not Exist",
            false,
            &env,
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::StartupEntryNotFound);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "creates and removes a temporary HKCU Run value on the host machine"]
    fn live_hkcu_round_trip() {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_ALL_ACCESS, KEY_READ, KEY_WRITE};
        use winreg::RegKey;

        let env = env_of(&[]);
        let name = "RinseLiveStartupTest";
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (run, _) = hkcu.create_subkey(RUN_KEY).unwrap();
        run.set_value(name, &r#""C:\Tools\rinse-test.exe" --flag"#)
            .unwrap();

        let entries = list_entries(&env);
        let entry = entries
            .iter()
            .find(|e| e.source == StartupSource::HkcuRun && e.name == name)
            .expect("test entry listed");
        assert!(
            entry.enabled,
            "enabled by default without an approval value"
        );
        assert_eq!(
            entry.executable.as_deref(),
            Some(r"C:\Tools\rinse-test.exe")
        );

        set_enabled(StartupSource::HkcuRun, name, false, &env).unwrap();
        let entries = list_entries(&env);
        let entry = entries
            .iter()
            .find(|e| e.source == StartupSource::HkcuRun && e.name == name)
            .unwrap();
        assert!(!entry.enabled);

        set_enabled(StartupSource::HkcuRun, name, true, &env).unwrap();
        let entries = list_entries(&env);
        let entry = entries
            .iter()
            .find(|e| e.source == StartupSource::HkcuRun && e.name == name)
            .unwrap();
        assert!(entry.enabled);

        // Clean up the Run value and the approval value.
        let run_key = hkcu
            .open_subkey_with_flags(RUN_KEY, KEY_ALL_ACCESS)
            .unwrap();
        let _ = run_key.delete_value(name);
        let (approved, _) = hkcu
            .create_subkey_with_flags(APPROVED_RUN, KEY_READ | KEY_WRITE)
            .unwrap();
        let _ = approved.delete_value(name);
    }
}
