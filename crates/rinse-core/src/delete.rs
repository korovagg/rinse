//! Tolerant, reparse-point-safe deletion of a category's contents. Locked or access-denied
//! files are skipped and counted, never forced; the directory being cleaned is never deleted.

use std::fs::{self, Metadata};
use std::path::Path;
use std::time::{Duration, SystemTime};

use crate::exclusions::is_excluded;

pub const FILE_ATTRIBUTE_READONLY: u32 = 0x1;
pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
pub const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
pub const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

/// Windows file attribute bits (0 on non-Windows targets).
pub fn file_attributes(meta: &Metadata) -> u32 {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes()
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        0
    }
}

/// True for symlinks, junctions and any other reparse point — such entries are never followed
/// and never deleted.
pub fn is_reparse(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        file_attributes(meta) & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Bytes, files and skipped files produced by one delete/clean operation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CleanOutcome {
    pub freed_bytes: u64,
    pub deleted_files: u64,
    pub skipped_files: u64,
    /// True when cancellation stopped the operation at a safe point between files.
    pub cancelled: bool,
}

impl CleanOutcome {
    pub fn add(&mut self, other: CleanOutcome) {
        self.freed_bytes += other.freed_bytes;
        self.deleted_files += other.deleted_files;
        self.skipped_files += other.skipped_files;
        self.cancelled |= other.cancelled;
    }
}

#[derive(Clone, Copy)]
pub struct DeleteOptions<'a> {
    /// Normalized exclusions (see [`crate::exclusions::sanitize_exclusions`]).
    pub exclusions: &'a [String],
    /// Files modified more recently than this are left alone; `Duration::ZERO` disables the filter.
    pub min_age: Duration,
    /// File names containing any of these substrings (case-insensitive) stay untouched.
    pub skip_name_parts: &'a [&'a str],
    /// Checked before each file/folder entry; when it returns true deletion stops at the next safe
    /// point and the current file operation has already completed.
    pub cancel: Option<&'a (dyn Fn() -> bool + Sync)>,
}

impl Default for DeleteOptions<'_> {
    fn default() -> Self {
        Self {
            exclusions: &[],
            min_age: Duration::ZERO,
            skip_name_parts: &[],
            cancel: None,
        }
    }
}

fn is_cancelled(options: &DeleteOptions) -> bool {
    options.cancel.is_some_and(|cancel| cancel())
}

fn cutoff_time(min_age: Duration) -> Option<SystemTime> {
    if min_age.is_zero() {
        None
    } else {
        SystemTime::now().checked_sub(min_age)
    }
}

/// True when the file name contains any of `parts` (case-insensitive).
pub fn name_skipped(path: &Path, parts: &[&str]) -> bool {
    if parts.is_empty() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let lower = name.to_lowercase();
    parts
        .iter()
        .any(|part| !part.is_empty() && lower.contains(&part.to_lowercase()))
}

fn remove_file(path: &Path, meta: &Metadata) -> bool {
    if fs::remove_file(path).is_ok() {
        return true;
    }
    // Clear the read-only attribute and try once more (common in temporary folders).
    if file_attributes(meta) & FILE_ATTRIBUTE_READONLY != 0 {
        let mut permissions = meta.permissions();
        // Windows-only: clears FILE_ATTRIBUTE_READONLY for the current user (no Unix mode bits).
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        if fs::set_permissions(path, permissions).is_ok() && fs::remove_file(path).is_ok() {
            return true;
        }
    }
    false
}

/// Deletes the contents of `dir` (the directory itself stays). Returns immediately when `dir`
/// does not exist, is excluded, or is itself a reparse point (a junction/symlink at a category
/// root is never followed). Never follows reparse points below the root either.
pub fn delete_dir_contents(dir: &Path, options: &DeleteOptions) -> CleanOutcome {
    let mut outcome = CleanOutcome::default();
    let Ok(root_meta) = fs::symlink_metadata(dir) else {
        return outcome;
    };
    if !root_meta.is_dir() || is_reparse(&root_meta) || is_excluded(dir, options.exclusions) {
        return outcome;
    }
    let cutoff = cutoff_time(options.min_age);
    delete_children(dir, options, cutoff, &mut outcome);
    outcome
}

fn delete_children(
    dir: &Path,
    options: &DeleteOptions,
    cutoff: Option<SystemTime>,
    outcome: &mut CleanOutcome,
) {
    if is_cancelled(options) {
        outcome.cancelled = true;
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if is_cancelled(options) {
            outcome.cancelled = true;
            return;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse(&meta) || meta.file_type().is_symlink() {
            continue;
        }
        if is_excluded(&path, options.exclusions) {
            continue;
        }
        let file_type = meta.file_type();
        if file_type.is_dir() {
            delete_children(&path, options, cutoff, outcome);
            if outcome.cancelled {
                return;
            }
            // Removes the folder only when it is empty now; a locked file keeps it alive.
            let _ = fs::remove_dir(&path);
        } else if file_type.is_file() {
            if name_skipped(&path, options.skip_name_parts) {
                continue;
            }
            if let Some(cutoff) = cutoff {
                if let Ok(modified) = meta.modified() {
                    if modified >= cutoff {
                        continue;
                    }
                }
            }
            if remove_file(&path, &meta) {
                outcome.deleted_files += 1;
                outcome.freed_bytes += meta.len();
            } else {
                outcome.skipped_files += 1;
                tracing::debug!("skipped locked file {}", path.display());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;

    fn write_file(path: &Path, len: usize) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut file = File::create(path).unwrap();
        file.write_all(&vec![b'x'; len]).unwrap();
    }

    /// Opens a file without delete sharing, so deletion fails while the handle is alive.
    fn open_locked(path: &Path) -> File {
        let mut options = File::options();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(0x1 | 0x2); // FILE_SHARE_READ | FILE_SHARE_WRITE
        }
        options.open(path).unwrap()
    }

    fn set_modified_days_ago(path: &Path, days: u64) {
        let file = File::options()
            .write(true)
            .open(path)
            .unwrap_or_else(|err| panic!("open {} for writing: {err}", path.display()));
        let time = SystemTime::now() - Duration::from_secs(days * 24 * 3600);
        file.set_times(fs::FileTimes::new().set_modified(time))
            .unwrap_or_else(|err| panic!("set_times {}: {err}", path.display()));
    }

    #[test]
    fn deletes_contents_but_keeps_the_root() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Temp");
        write_file(&root.join("a.tmp"), 10);
        write_file(&root.join("nested").join("b.tmp"), 20);
        fs::create_dir_all(root.join("empty")).unwrap();

        let outcome = delete_dir_contents(&root, &DeleteOptions::default());
        assert_eq!(outcome.deleted_files, 2);
        assert_eq!(outcome.freed_bytes, 30);
        assert_eq!(outcome.skipped_files, 0);
        assert!(root.is_dir());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    }

    #[test]
    fn fresh_files_are_kept_when_a_min_age_is_set() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Temp");
        write_file(&root.join("old.tmp"), 5);
        write_file(&root.join("fresh.tmp"), 7);
        write_file(&root.join("dir").join("old-nested.tmp"), 3);
        write_file(&root.join("dir").join("fresh-nested.tmp"), 9);
        set_modified_days_ago(&root.join("old.tmp"), 3);
        set_modified_days_ago(&root.join("dir").join("old-nested.tmp"), 3);

        let options = DeleteOptions {
            min_age: Duration::from_secs(24 * 3600),
            ..DeleteOptions::default()
        };
        let outcome = delete_dir_contents(&root, &options);
        assert_eq!(outcome.deleted_files, 2);
        assert_eq!(outcome.freed_bytes, 8);
        assert!(!root.join("old.tmp").exists());
        assert!(!root.join("dir").join("old-nested.tmp").exists());
        assert!(root.join("fresh.tmp").exists());
        assert!(root.join("dir").join("fresh-nested.tmp").exists());
    }

    #[test]
    fn locked_files_are_skipped_and_counted() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Temp");
        write_file(&root.join("locked.tmp"), 4);
        write_file(&root.join("free.tmp"), 6);
        let _handle = open_locked(&root.join("locked.tmp"));

        // An open handle without FILE_SHARE_DELETE makes remove_file fail on Windows.
        let outcome = delete_dir_contents(&root, &DeleteOptions::default());
        assert!(!root.join("free.tmp").exists());
        assert_eq!(outcome.deleted_files, 1);
        assert_eq!(outcome.freed_bytes, 6);
        assert_eq!(outcome.skipped_files, 1);
        assert!(root.join("locked.tmp").exists());
    }

    #[test]
    fn read_only_files_are_deleted() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Temp");
        let path = root.join("readonly.tmp");
        write_file(&path, 3);
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions).unwrap();

        let outcome = delete_dir_contents(&root, &DeleteOptions::default());
        assert_eq!(outcome.deleted_files, 1);
        assert!(!path.exists());
    }

    #[test]
    fn exclusions_are_never_touched() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Temp");
        let keep = root.join("keep");
        write_file(&keep.join("precious.bin"), 100);
        write_file(&root.join("keep2").join("gone.bin"), 5);
        write_file(&root.join("junk.bin"), 5);
        let exclusions =
            crate::exclusions::sanitize_exclusions(&[keep.to_string_lossy().to_string()]);

        let options = DeleteOptions {
            exclusions: &exclusions,
            ..DeleteOptions::default()
        };
        let outcome = delete_dir_contents(&root, &options);
        assert_eq!(outcome.deleted_files, 2);
        assert!(keep.join("precious.bin").exists());
        assert!(!root.join("keep2").join("gone.bin").exists());

        // Excluding the category root itself skips everything.
        let root_norm =
            crate::exclusions::sanitize_exclusions(&[root.to_string_lossy().to_string()]);
        let options = DeleteOptions {
            exclusions: &root_norm,
            ..DeleteOptions::default()
        };
        write_file(&root.join("again.bin"), 1);
        let outcome = delete_dir_contents(&root, &options);
        assert_eq!(outcome, CleanOutcome::default());
        assert!(root.join("again.bin").exists());
    }

    #[test]
    fn skipped_names_are_respected() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Panther");
        write_file(&root.join("setupact.log"), 5);
        write_file(&root.join("Unattend.xml"), 5);
        write_file(&root.join("unattend_backup.xml"), 5);
        let options = DeleteOptions {
            skip_name_parts: &["unattend"],
            ..DeleteOptions::default()
        };
        let outcome = delete_dir_contents(&root, &options);
        assert_eq!(outcome.deleted_files, 1);
        assert!(!root.join("setupact.log").exists());
        assert!(root.join("Unattend.xml").exists());
        assert!(root.join("unattend_backup.xml").exists());
    }

    #[test]
    fn cancellation_stops_between_files_without_corruption() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Temp");
        for index in 0..5 {
            write_file(&root.join(format!("file-{index}.tmp")), 1);
        }
        let checks = AtomicUsize::new(0);
        let cancel = || checks.fetch_add(1, Ordering::SeqCst) >= 2;
        let options = DeleteOptions {
            cancel: Some(&cancel),
            ..DeleteOptions::default()
        };
        let outcome = delete_dir_contents(&root, &options);
        assert!(outcome.cancelled);
        // Exactly one file was removed before the cancel check stopped the loop; the remaining
        // files stay intact and the directory itself still exists.
        assert_eq!(outcome.deleted_files, 1);
        assert_eq!(outcome.freed_bytes, 1);
        assert!(root.is_dir());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 4);
    }

    #[test]
    fn a_cancelled_operation_started_before_any_entry_does_not_delete_anything() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("Temp");
        write_file(&root.join("a.tmp"), 4);
        let cancelled = AtomicBool::new(true);
        let cancel = || cancelled.load(Ordering::SeqCst);
        let options = DeleteOptions {
            cancel: Some(&cancel),
            ..DeleteOptions::default()
        };
        let outcome = delete_dir_contents(&root, &options);
        assert!(outcome.cancelled);
        assert_eq!(outcome.deleted_files, 0);
        assert!(root.join("a.tmp").exists());
    }

    #[cfg(windows)]
    #[test]
    fn junctions_are_not_followed_and_not_deleted() {
        let base = tempfile::tempdir().unwrap();
        let outside = base.path().join("outside");
        write_file(&outside.join("precious.txt"), 42);
        let root = base.path().join("Temp");
        write_file(&root.join("junk.tmp"), 1);
        let junction = root.join("link");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J failed");

        let outcome = delete_dir_contents(&root, &DeleteOptions::default());
        assert_eq!(outcome.deleted_files, 1);
        assert!(outside.join("precious.txt").exists());
        assert!(junction.exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_at_the_category_root_is_not_followed() {
        let base = tempfile::tempdir().unwrap();
        let real = base.path().join("real");
        write_file(&real.join("precious.txt"), 42);
        let junction = base.path().join("Temp");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&real)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J failed");

        let outcome = delete_dir_contents(&junction, &DeleteOptions::default());
        assert_eq!(outcome, CleanOutcome::default());
        assert!(real.join("precious.txt").exists());
    }
}
