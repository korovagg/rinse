//! Local cleanup history stored next to the executable (`history.json`). The non-elevated UI
//! process writes it; the installer makes the file writable by Users.

use std::path::{Path, PathBuf};

use chrono::Utc;

use crate::model::HistoryEntry;

pub const HISTORY_FILE_NAME: &str = "history.json";
/// Number of most recent entries kept on disk.
pub const HISTORY_LIMIT: usize = 200;

/// Current UTC timestamp in the format stored in history entries.
pub fn now_timestamp() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn history_path(root: &Path) -> PathBuf {
    root.join(HISTORY_FILE_NAME)
}

/// Loads entries newest-first. A missing or corrupt file yields an empty list.
pub fn load(root: &Path) -> Vec<HistoryEntry> {
    let path = history_path(root);
    let Ok(bytes) = std::fs::read(&path) else {
        return Vec::new();
    };
    match serde_json::from_slice::<Vec<HistoryEntry>>(&bytes) {
        Ok(entries) => entries,
        Err(err) => {
            tracing::warn!("ignoring unreadable history {}: {err}", path.display());
            Vec::new()
        }
    }
}

/// Prepends one entry (newest first), trims to [`HISTORY_LIMIT`] and writes the file.
pub fn record(root: &Path, entry: &HistoryEntry) -> std::io::Result<()> {
    let mut entries = load(root);
    entries.insert(0, entry.clone());
    entries.truncate(HISTORY_LIMIT);
    std::fs::create_dir_all(root)?;
    let data = serde_json::to_vec_pretty(&entries).map_err(std::io::Error::other)?;
    std::fs::write(history_path(root), data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{HistoryCategory, HistoryKind};

    fn entry(bytes: u64) -> HistoryEntry {
        HistoryEntry {
            timestamp: "2026-12-28T17:00:00Z".into(),
            kind: HistoryKind::Clean,
            bytes,
            categories: vec![HistoryCategory {
                id: "user_temp".into(),
                freed_bytes: bytes,
                deleted_files: 3,
            }],
            files: None,
            cancelled: false,
        }
    }

    #[test]
    fn record_prepends_and_round_trips() {
        let root = std::env::temp_dir().join(format!("rinse-history-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        assert!(load(&root).is_empty());

        record(&root, &entry(100)).unwrap();
        record(&root, &entry(200)).unwrap();
        let loaded = load(&root);
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].bytes, 200);
        assert_eq!(loaded[1].categories[0].id, "user_temp");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn record_trims_to_the_limit() {
        let root = std::env::temp_dir().join(format!("rinse-history-limit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for index in 0..(HISTORY_LIMIT + 5) {
            record(&root, &entry(index as u64)).unwrap();
        }
        let loaded = load(&root);
        assert_eq!(loaded.len(), HISTORY_LIMIT);
        assert_eq!(loaded[0].bytes, (HISTORY_LIMIT + 4) as u64);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn corrupt_history_is_ignored() {
        let root = std::env::temp_dir().join(format!("rinse-history-bad-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(history_path(&root), b"{ not json").unwrap();
        assert!(load(&root).is_empty());
        record(&root, &entry(1)).unwrap();
        assert_eq!(load(&root).len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn timestamps_are_utc_rfc3339() {
        let stamp = now_timestamp();
        assert!(stamp.ends_with('Z'));
        assert_eq!(stamp.len(), 20);
    }
}
