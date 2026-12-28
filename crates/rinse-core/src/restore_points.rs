//! Old restore points category: Volume Shadow Copies are enumerated with WMI, and every copy
//! except the newest one per volume can be deleted with `vssadmin delete shadows /shadow={id}
//! /quiet` (elevated helper only).

use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use crate::delete::CleanOutcome;
use crate::errors::AppResult;

/// WMI delivers 64-bit integers either as strings or as numbers depending on the provider and
/// the property; accept both so a size is never silently read as zero.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum WmiNumber {
    Text(String),
    Unsigned(u64),
    Signed(i64),
    Float(f64),
}

impl WmiNumber {
    pub fn as_u64(&self) -> Option<u64> {
        match self {
            WmiNumber::Text(text) => text.trim().parse::<u64>().ok(),
            WmiNumber::Unsigned(value) => Some(*value),
            WmiNumber::Signed(value) => u64::try_from(*value).ok(),
            WmiNumber::Float(value) if *value >= 0.0 => Some(*value as u64),
            WmiNumber::Float(_) => None,
        }
    }
}

/// Sortable key `YYYYMMDDHHMMSS` from a DMTF (CIM) datetime like `20261228120000.000000-000`.
pub fn dmtf_sort_key(raw: &str) -> Option<u64> {
    let digits: String = raw
        .trim()
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .take(14)
        .collect();
    if digits.len() == 14 {
        digits.parse().ok()
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShadowInfo {
    pub id: String,
    /// DMTF datetime of the shadow copy creation.
    pub install_date: String,
    /// Volume the shadow copy belongs to (`\\?\Volume{...}\`).
    pub volume: String,
}

/// Ids of shadow copies to delete: on every volume, every copy except the newest one.
pub fn ids_to_delete(shadows: &[ShadowInfo]) -> Vec<String> {
    let mut newest: HashMap<&str, (u64, usize)> = HashMap::new();
    for (index, shadow) in shadows.iter().enumerate() {
        let key = dmtf_sort_key(&shadow.install_date).unwrap_or(0);
        let entry = newest.entry(shadow.volume.as_str()).or_insert((key, index));
        if key > entry.0 {
            *entry = (key, index);
        }
    }
    let keep: HashSet<usize> = newest.values().map(|(_, index)| *index).collect();
    shadows
        .iter()
        .enumerate()
        .filter(|(index, _)| !keep.contains(index))
        .map(|(_, shadow)| shadow.id.clone())
        .collect()
}

/// What the category scan needs: space currently used by all shadow copies and how many old
/// copies would be deleted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RestorePointsScan {
    pub used_bytes: u64,
    pub to_delete: u64,
}

#[cfg(windows)]
mod imp {
    use serde::Deserialize;
    use wmi::WMIConnection;

    use super::{ids_to_delete, RestorePointsScan, ShadowInfo, WmiNumber};
    use crate::delete::CleanOutcome;
    use crate::errors::{AppError, AppResult, ErrorCode};
    use crate::process;

    #[allow(non_snake_case)]
    #[derive(Deserialize)]
    struct RawShadow {
        ID: Option<String>,
        InstallDate: Option<String>,
        VolumeName: Option<String>,
    }

    #[allow(non_snake_case)]
    #[derive(Deserialize)]
    struct RawStorage {
        UsedSpace: Option<WmiNumber>,
    }

    fn wmi_error(context: &str, err: impl std::fmt::Display) -> AppError {
        AppError::with_detail(ErrorCode::RestorePointsFailed, format!("{context}: {err}"))
    }

    fn query_shadows() -> AppResult<(Vec<ShadowInfo>, u64)> {
        let conn = WMIConnection::new().map_err(|err| wmi_error("WMI connect", err))?;
        let raw: Vec<RawShadow> = conn
            .raw_query("SELECT ID, InstallDate, VolumeName FROM Win32_ShadowCopy")
            .map_err(|err| wmi_error("Win32_ShadowCopy", err))?;
        let shadows: Vec<ShadowInfo> = raw
            .into_iter()
            .filter_map(|row| {
                Some(ShadowInfo {
                    id: row.ID?,
                    install_date: row.InstallDate.unwrap_or_default(),
                    volume: row.VolumeName.unwrap_or_default(),
                })
            })
            .collect();
        let used_bytes = query_used(&conn);
        Ok((shadows, used_bytes))
    }

    fn query_used(conn: &WMIConnection) -> u64 {
        let rows: Vec<RawStorage> =
            match conn.raw_query("SELECT UsedSpace FROM Win32_ShadowStorage") {
                Ok(rows) => rows,
                Err(err) => {
                    tracing::warn!("Win32_ShadowStorage query failed: {err}");
                    return 0;
                }
            };
        rows.iter()
            .filter_map(|row| row.UsedSpace.as_ref())
            .filter_map(WmiNumber::as_u64)
            .sum()
    }

    pub fn query() -> AppResult<Option<RestorePointsScan>> {
        let (shadows, used_bytes) = query_shadows()?;
        let ids = ids_to_delete(&shadows);
        if ids.is_empty() {
            return Ok(None);
        }
        Ok(Some(RestorePointsScan {
            used_bytes,
            to_delete: ids.len() as u64,
        }))
    }

    pub fn clean() -> AppResult<CleanOutcome> {
        let (shadows, used_before) = query_shadows()?;
        let ids = ids_to_delete(&shadows);
        if ids.is_empty() {
            return Ok(CleanOutcome::default());
        }
        let mut outcome = CleanOutcome::default();
        let mut first_error: Option<AppError> = None;
        for id in &ids {
            let shadow_arg = format!("/shadow={id}");
            let result = process::run_hidden(
                "vssadmin.exe",
                &["delete", "shadows", &shadow_arg, "/quiet"],
            );
            match result {
                Ok(output) if output.success => outcome.deleted_files += 1,
                Ok(output) => {
                    outcome.skipped_files += 1;
                    let detail = output.failure_detail("vssadmin.exe");
                    tracing::warn!("cannot delete shadow copy {id}: {detail}");
                    first_error.get_or_insert_with(|| {
                        AppError::with_detail(ErrorCode::RestorePointsFailed, detail)
                    });
                }
                Err(err) => {
                    outcome.skipped_files += 1;
                    let detail = format!("cannot start vssadmin.exe: {err}");
                    tracing::warn!("cannot delete shadow copy {id}: {detail}");
                    first_error.get_or_insert_with(|| {
                        AppError::with_detail(ErrorCode::RestorePointsFailed, detail)
                    });
                }
            }
        }
        if outcome.deleted_files == 0 {
            return Err(
                first_error.unwrap_or_else(|| AppError::new(ErrorCode::RestorePointsFailed))
            );
        }
        let used_after = WMIConnection::new()
            .map(|conn| query_used(&conn))
            .unwrap_or(0);
        outcome.freed_bytes = used_before.saturating_sub(used_after);
        Ok(outcome)
    }
}

/// Measures old restore points; `None` when there is nothing to delete (fewer than two copies).
pub fn query() -> AppResult<Option<RestorePointsScan>> {
    #[cfg(windows)]
    {
        imp::query()
    }
    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

/// Deletes all shadow copies except the newest one per volume (elevated helper only).
pub fn clean() -> AppResult<CleanOutcome> {
    #[cfg(windows)]
    {
        imp::clean()
    }
    #[cfg(not(windows))]
    {
        Err(crate::errors::AppError::new(
            crate::errors::ErrorCode::RestorePointsFailed,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shadow(id: &str, date: &str, volume: &str) -> ShadowInfo {
        ShadowInfo {
            id: id.into(),
            install_date: date.into(),
            volume: volume.into(),
        }
    }

    #[test]
    fn wmi_numbers_parse_as_strings_or_numbers() {
        let text: WmiNumber = serde_json::from_str("\"2629562368\"").unwrap();
        let unsigned: WmiNumber = serde_json::from_str("2629562368").unwrap();
        let small: WmiNumber = serde_json::from_str("42").unwrap();
        let negative: WmiNumber = serde_json::from_str("-5").unwrap();
        assert_eq!(text.as_u64(), Some(2_629_562_368));
        assert_eq!(unsigned.as_u64(), Some(2_629_562_368));
        assert_eq!(small.as_u64(), Some(42));
        assert_eq!(negative.as_u64(), None);
        // Rows are deserialized the same way the WMI provider returns them.
        #[allow(non_snake_case)]
        #[derive(Deserialize)]
        struct Row {
            UsedSpace: Option<WmiNumber>,
        }
        let from_text: Row = serde_json::from_str(r#"{"UsedSpace":"2629562368"}"#).unwrap();
        let from_number: Row = serde_json::from_str(r#"{"UsedSpace":2629562368}"#).unwrap();
        let missing: Row = serde_json::from_str("{}").unwrap();
        let sum: u64 = [from_text, from_number, missing]
            .iter()
            .filter_map(|row| row.UsedSpace.as_ref())
            .filter_map(WmiNumber::as_u64)
            .sum();
        assert_eq!(sum, 2 * 2_629_562_368);
    }

    #[test]
    fn parses_dmtf_datetimes() {
        assert_eq!(
            dmtf_sort_key("20261228120000.000000-000"),
            Some(20261228120000)
        );
        assert_eq!(
            dmtf_sort_key("20261228120000.123456+180"),
            Some(20261228120000)
        );
        assert_eq!(dmtf_sort_key("bad"), None);
        assert_eq!(dmtf_sort_key(""), None);
    }

    #[test]
    fn keeps_the_newest_copy_per_volume() {
        let shadows = vec![
            shadow("{a}", "20261201080000.000000-000", r"\\?\Volume{1}\"),
            shadow("{b}", "20261228120000.000000-000", r"\\?\Volume{1}\"),
            shadow("{c}", "20261210090000.000000-000", r"\\?\Volume{1}\"),
            shadow("{d}", "20261215090000.000000-000", r"\\?\Volume{2}\"),
            shadow("{e}", "20261220090000.000000-000", r"\\?\Volume{2}\"),
        ];
        let mut ids = ids_to_delete(&shadows);
        ids.sort();
        assert_eq!(ids, vec!["{a}", "{c}", "{d}"]);
    }

    #[test]
    fn nothing_is_deleted_when_each_volume_has_one_copy() {
        let shadows = vec![
            shadow("{a}", "20261201080000.000000-000", r"\\?\Volume{1}\"),
            shadow("{b}", "20261228120000.000000-000", r"\\?\Volume{2}\"),
        ];
        assert!(ids_to_delete(&shadows).is_empty());
        assert!(ids_to_delete(&[]).is_empty());
    }

    #[test]
    fn ties_keep_one_copy() {
        let shadows = vec![
            shadow("{a}", "20261228120000.000000-000", r"\\?\Volume{1}\"),
            shadow("{b}", "20261228120000.000000-000", r"\\?\Volume{1}\"),
        ];
        assert_eq!(ids_to_delete(&shadows), vec!["{b}"]);
    }
}
