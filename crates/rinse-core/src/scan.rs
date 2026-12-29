//! Measuring cleanup categories: user-level categories run in the UI process, system and
//! advanced categories are measured inside the elevated helper (the same code).

use std::path::Path;

use walkdir::WalkDir;

use crate::categories::{self, CategoryDef, CategoryKind, SpecialKind, TargetMode};
use crate::delete::{is_reparse, name_skipped};
use crate::exclusions::{is_excluded, sanitize_exclusions};
use crate::hibernation;
use crate::model::{CategoryScan, ScanOutcome, ScanProgress, ScanState};
use crate::pattern::resolve_pattern;
use crate::recycle;
use crate::restore_points;
use crate::state::ControlFlags;
use crate::windows_old;

/// Environment lookup used to expand `%VAR%` targets. Production code passes [`real_env`].
pub type Env<'a> = &'a dyn Fn(&str) -> Option<String>;

/// The real process environment.
pub fn real_env(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// Measures one directory tree: regular files only, reparse points are not followed, excluded
/// paths, file names matching `skip_name_parts` and files younger than `min_age_hours` are
/// skipped. Returns (bytes, files). Used where cancellation is not needed.
pub fn measure_dir(
    dir: &Path,
    exclusions: &[String],
    skip_name_parts: &[&str],
    min_age_hours: u32,
) -> (u64, u64) {
    let (bytes, files, _cancelled) = measure_dir_with_control(
        dir,
        exclusions,
        skip_name_parts,
        min_age_hours,
        &ControlFlags::default(),
    );
    (bytes, files)
}

/// Like [`measure_dir`], but stops between entries when `control.scan_cancelled()` is set and
/// returns the cancellation flag. Reading directory metadata is safe to abandon this way.
pub fn measure_dir_with_control(
    dir: &Path,
    exclusions: &[String],
    skip_name_parts: &[&str],
    min_age_hours: u32,
    control: &ControlFlags,
) -> (u64, u64, bool) {
    let Ok(root_meta) = std::fs::symlink_metadata(dir) else {
        return (0, 0, false);
    };
    if !root_meta.is_dir() || is_reparse(&root_meta) || is_excluded(dir, exclusions) {
        return (0, 0, false);
    }
    let cutoff = if min_age_hours == 0 {
        None
    } else {
        std::time::SystemTime::now().checked_sub(std::time::Duration::from_secs(
            u64::from(min_age_hours) * 3600,
        ))
    };
    let mut bytes = 0u64;
    let mut files = 0u64;
    let walker = WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
                return false;
            };
            if is_reparse(&meta) || meta.file_type().is_symlink() {
                return false;
            }
            if entry.file_type().is_dir() && is_excluded(entry.path(), exclusions) {
                return false;
            }
            true
        });
    for entry in walker.flatten() {
        if control.scan_cancelled() {
            return (bytes, files, true);
        }
        if !entry.file_type().is_file() {
            continue;
        }
        if name_skipped(entry.path(), skip_name_parts) || is_excluded(entry.path(), exclusions) {
            continue;
        }
        if let Ok(meta) = std::fs::symlink_metadata(entry.path()) {
            if let (Some(cutoff), Ok(modified)) = (cutoff, meta.modified()) {
                if modified >= cutoff {
                    continue;
                }
            }
            bytes += meta.len();
            files += 1;
        }
    }
    (bytes, files, control.scan_cancelled())
}

fn scan_files(
    def: &CategoryDef,
    targets: &[crate::categories::FileTarget],
    env: Env,
    exclusions: &[String],
    control: &ControlFlags,
) -> (Option<CategoryScan>, bool) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    for target in targets {
        for path in resolve_pattern(target.pattern, env) {
            if control.scan_cancelled() {
                return (None, true);
            }
            match target.mode {
                TargetMode::DirContents => {
                    let (dir_bytes, dir_files, cancelled) = measure_dir_with_control(
                        &path,
                        exclusions,
                        target.skip_name_parts,
                        target.min_age_hours,
                        control,
                    );
                    bytes += dir_bytes;
                    files += dir_files;
                    if cancelled {
                        return (None, true);
                    }
                }
                TargetMode::File => {
                    if !path.is_file()
                        || is_excluded(&path, exclusions)
                        || name_skipped(&path, target.skip_name_parts)
                    {
                        continue;
                    }
                    if let Ok(meta) = std::fs::symlink_metadata(&path) {
                        if !is_reparse(&meta) {
                            bytes += meta.len();
                            files += 1;
                        }
                    }
                }
            }
        }
    }
    (Some(base_scan(def, bytes, files, None)), false)
}

fn base_scan(
    def: &CategoryDef,
    bytes: u64,
    files: u64,
    error: Option<crate::errors::AppError>,
) -> CategoryScan {
    CategoryScan {
        id: def.id.to_string(),
        group: def.group,
        requires_admin: def.group.requires_admin(),
        default_checked: def.default_checked,
        auto_clean: def.auto_clean,
        bytes,
        files,
        error,
    }
}

/// Measures a single category. Returns `None` for optional categories that do not apply on this
/// PC (no hibernation file, fewer than two restore points, no Windows.old folders). The boolean
/// is true when the scan was cancelled before this category was measured completely.
pub fn scan_category(
    def: &CategoryDef,
    env: Env,
    exclusions: &[String],
    control: &ControlFlags,
) -> (Option<CategoryScan>, bool) {
    match def.kind {
        CategoryKind::Files(targets) => scan_files(def, targets, env, exclusions, control),
        CategoryKind::Special(kind) => {
            if control.scan_cancelled() {
                return (None, true);
            }
            let scan = match kind {
                SpecialKind::RecycleBin => match recycle::query() {
                    Ok(info) => Some(base_scan(def, info.bytes, info.items, None)),
                    Err(error) => Some(base_scan(def, 0, 0, Some(error))),
                },
                SpecialKind::Hibernation => hibernation::query(env)
                    .map(|bytes| base_scan(def, bytes, u64::from(bytes > 0), None)),
                SpecialKind::RestorePoints => match restore_points::query() {
                    Ok(Some(scan)) => Some(base_scan(def, scan.used_bytes, scan.to_delete, None)),
                    Ok(None) => None,
                    Err(error) => Some(base_scan(def, 0, 0, Some(error))),
                },
                SpecialKind::WindowsOld => windows_old::query(env, exclusions, control)
                    .map(|(bytes, files)| base_scan(def, bytes, files, None)),
            };
            // Special operations are not interrupted mid-way; a cancellation that arrived during
            // one is reported once it finishes.
            let cancelled = control.scan_cancelled();
            if cancelled && matches!(kind, SpecialKind::WindowsOld) {
                (None, true)
            } else {
                (scan, false)
            }
        }
    }
}

fn scan_defs(
    defs: impl Iterator<Item = &'static CategoryDef>,
    exclusions: &[String],
    env: Env,
    control: &ControlFlags,
    on_progress: &dyn Fn(ScanProgress),
) -> ScanOutcome {
    let exclusions = sanitize_exclusions(exclusions);
    let mut scans = Vec::new();
    let mut cancelled = false;
    for def in defs {
        if control.scan_cancelled() {
            cancelled = true;
            break;
        }
        on_progress(ScanProgress {
            category: def.id.to_string(),
            state: ScanState::Started,
            error: None,
        });
        let (scan, category_cancelled) = scan_category(def, env, &exclusions, control);
        if category_cancelled {
            cancelled = true;
            break;
        }
        if let Some(scan) = &scan {
            if scan.error.is_some() {
                on_progress(ScanProgress {
                    category: def.id.to_string(),
                    state: ScanState::Failed,
                    error: scan.error.clone(),
                });
            } else {
                on_progress(ScanProgress {
                    category: def.id.to_string(),
                    state: ScanState::Finished,
                    error: None,
                });
            }
            scans.push(scan.clone());
        } else {
            // Optional category that does not apply: report it as finished so the UI can drop
            // its "scanning" marker.
            on_progress(ScanProgress {
                category: def.id.to_string(),
                state: ScanState::Finished,
                error: None,
            });
        }
        if control.scan_cancelled() {
            cancelled = true;
            break;
        }
    }
    ScanOutcome {
        categories: scans,
        cancelled,
    }
}

/// Measures user-level categories (no elevation required).
pub fn scan_user_categories(
    exclusions: &[String],
    env: Env,
    control: &ControlFlags,
    on_progress: &dyn Fn(ScanProgress),
) -> ScanOutcome {
    scan_defs(
        categories::user_categories(),
        exclusions,
        env,
        control,
        on_progress,
    )
}

/// Measures system and advanced categories (elevated helper only).
pub fn scan_system_categories(
    exclusions: &[String],
    env: Env,
    control: &ControlFlags,
    on_progress: &dyn Fn(ScanProgress),
) -> ScanOutcome {
    scan_defs(
        categories::elevated_categories(),
        exclusions,
        env,
        control,
        on_progress,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::CategoryGroup;
    use std::fs;

    fn env_map(pairs: Vec<(&'static str, String)>) -> impl Fn(&str) -> Option<String> {
        move |name: &str| {
            pairs
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.clone())
        }
    }

    #[test]
    fn measures_files_and_skips_exclusions_and_reparse_points() {
        let base = tempfile::tempdir().unwrap();
        let dir = base.path().join("data");
        fs::create_dir_all(dir.join("nested")).unwrap();
        fs::create_dir_all(dir.join("keep")).unwrap();
        fs::write(dir.join("a.bin"), vec![0u8; 10]).unwrap();
        fs::write(dir.join("nested").join("b.bin"), vec![0u8; 20]).unwrap();
        fs::write(dir.join("keep").join("c.bin"), vec![0u8; 40]).unwrap();
        fs::write(dir.join("unattend.xml"), vec![0u8; 80]).unwrap();

        let excluded = crate::exclusions::sanitize_exclusions(&[dir
            .join("keep")
            .to_string_lossy()
            .to_string()]);
        let (bytes, files) = measure_dir(&dir, &excluded, &[], 0);
        assert_eq!(bytes, 10 + 20 + 80);
        assert_eq!(files, 3);

        let (bytes, files) = measure_dir(&dir, &excluded, &["unattend"], 0);
        assert_eq!(bytes, 30);
        assert_eq!(files, 2);

        // Excluding the measured directory itself yields nothing.
        let excluded_root =
            crate::exclusions::sanitize_exclusions(&[dir.to_string_lossy().to_string()]);
        assert_eq!(measure_dir(&dir, &excluded_root, &[], 0), (0, 0));
    }

    fn set_modified_days_ago(path: &Path, days: u64) {
        let file = fs::File::options().write(true).open(path).unwrap();
        let time = std::time::SystemTime::now() - std::time::Duration::from_secs(days * 24 * 3600);
        file.set_times(fs::FileTimes::new().set_modified(time))
            .unwrap();
    }

    #[test]
    fn scans_user_categories_with_a_fake_environment() {
        let base = tempfile::tempdir().unwrap();
        let temp = base.path().join("Temp");
        let crash = base.path().join("CrashDumps");
        fs::create_dir_all(&temp).unwrap();
        fs::create_dir_all(&crash).unwrap();
        fs::write(temp.join("old.tmp"), vec![0u8; 100]).unwrap();
        fs::write(temp.join("fresh.tmp"), vec![0u8; 70]).unwrap();
        set_modified_days_ago(&temp.join("old.tmp"), 3);
        fs::write(crash.join("app.dmp"), vec![0u8; 50]).unwrap();

        // %LOCALAPPDATA% points at the fixture root; %TEMP% at the fixture temp folder.
        let env = env_map(vec![
            ("TEMP", temp.to_string_lossy().to_string()),
            ("LOCALAPPDATA", base.path().to_string_lossy().to_string()),
        ]);

        let visited = std::cell::RefCell::new(Vec::new());
        let control = ControlFlags::default();
        let outcome = scan_user_categories(&[], &env, &control, &|progress| {
            visited.borrow_mut().push(progress)
        });
        let visited = visited.into_inner();
        assert!(visited.iter().any(|p| p.state == ScanState::Started));
        assert_eq!(visited.len(), categories::user_categories().count() * 2);
        assert!(!outcome.cancelled);
        let scans = outcome.categories;

        // Files younger than 24 hours are not measured: the shown size matches what would be
        // freed by a clean now.
        let temp_scan = scans.iter().find(|s| s.id == "user_temp").unwrap();
        assert_eq!(temp_scan.bytes, 100);
        assert_eq!(temp_scan.files, 1);
        assert_eq!(temp_scan.group, CategoryGroup::User);
        assert!(!temp_scan.requires_admin);

        let crash_scan = scans.iter().find(|s| s.id == "crash_dumps").unwrap();
        assert_eq!(crash_scan.bytes, 50);
        assert_eq!(crash_scan.files, 1);

        // Optional special categories that do not apply are omitted.
        assert!(!scans.iter().any(|s| s.id == "hibernation"));
        assert!(!scans.iter().any(|s| s.id == "restore_points"));
    }

    #[test]
    fn cancellation_stops_between_categories_and_returns_partial_results() {
        let base = tempfile::tempdir().unwrap();
        let temp = base.path().join("Temp");
        let crash = base.path().join("CrashDumps");
        fs::create_dir_all(&temp).unwrap();
        fs::create_dir_all(&crash).unwrap();
        fs::write(temp.join("old.tmp"), vec![0u8; 100]).unwrap();
        set_modified_days_ago(&temp.join("old.tmp"), 3);
        fs::write(crash.join("app.dmp"), vec![0u8; 50]).unwrap();
        let env = env_map(vec![
            ("TEMP", temp.to_string_lossy().to_string()),
            ("LOCALAPPDATA", base.path().to_string_lossy().to_string()),
        ]);
        let control = ControlFlags::default();
        let outcome = scan_user_categories(&[], &env, &control, &|progress| {
            if progress.category == "user_temp"
                && progress.state == ScanState::Finished
                && !control.scan_cancelled()
            {
                control.cancel_scan();
            }
        });
        assert!(outcome.cancelled);
        assert_eq!(outcome.categories.len(), 1);
        assert_eq!(outcome.categories[0].id, "user_temp");
        assert_eq!(outcome.categories[0].bytes, 100);
    }

    #[test]
    fn an_already_cancelled_scan_measures_nothing() {
        let control = ControlFlags::default();
        control.cancel_scan();
        let outcome = scan_user_categories(&[], &env_map(vec![]), &control, &|_progress| {
            panic!("no category should start")
        });
        assert!(outcome.cancelled);
        assert!(outcome.categories.is_empty());
    }
}
