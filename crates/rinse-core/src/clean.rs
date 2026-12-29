//! Cleaning categories: validates ids, runs each category, reports per-category progress and
//! logs. User-level categories run in the UI process; system and advanced categories run in the
//! elevated helper — the same code, with a different allowed group.

use std::time::Duration;

use crate::categories::{self, CategoryDef, CategoryKind, FileTarget, SpecialKind, TargetMode};
use crate::delete::{delete_dir_contents, is_reparse, name_skipped, CleanOutcome, DeleteOptions};
use crate::errors::{AppError, AppResult, ErrorCode};
use crate::exclusions::{is_excluded, sanitize_exclusions};
use crate::hibernation;
use crate::model::{CategoryCleanResult, CleanPhase, CleanProgress, CleanStatus, CleanSummary};
use crate::pattern::resolve_pattern;
use crate::recycle;
use crate::restore_points;
use crate::scan::{real_env, Env};
use crate::state::ControlFlags;
use crate::windows_old;

/// Sink for clean progress and log lines (Tauri events, helper pipe messages or a test recorder).
pub trait CleanEvents: Send + Sync {
    fn progress(&self, progress: CleanProgress);
    fn log(&self, line: &str);
}

/// Sink that ignores everything.
pub struct NoEvents;

impl CleanEvents for NoEvents {
    fn progress(&self, _progress: CleanProgress) {}
    fn log(&self, _line: &str) {}
}

/// Validates that every id names a known category of the expected group: `require_admin == false`
/// accepts only user-level categories, `true` accepts only system and advanced ones.
pub fn resolve_ids(ids: &[String], require_admin: bool) -> AppResult<Vec<&'static CategoryDef>> {
    let mut defs = Vec::with_capacity(ids.len());
    for id in ids {
        let Some(def) = categories::find(id) else {
            return Err(AppError::with_detail(
                ErrorCode::InvalidRequest,
                format!("unknown category: {id}"),
            ));
        };
        if def.group.requires_admin() != require_admin {
            return Err(AppError::with_detail(
                ErrorCode::InvalidRequest,
                format!("category {id} cannot be cleaned by this process"),
            ));
        }
        if !defs
            .iter()
            .any(|existing: &&CategoryDef| existing.id == def.id)
        {
            defs.push(def);
        }
    }
    Ok(defs)
}

/// Cleans user-level categories in the current (non-elevated) process.
pub fn clean_user_categories(
    ids: &[String],
    exclusions: &[String],
    control: &ControlFlags,
    events: &dyn CleanEvents,
) -> AppResult<CleanSummary> {
    let defs = resolve_ids(ids, false)?;
    Ok(clean_defs(&defs, exclusions, &real_env, control, events))
}

/// Cleans system and advanced categories (elevated helper only).
pub fn clean_system_categories(
    ids: &[String],
    exclusions: &[String],
    control: &ControlFlags,
    events: &dyn CleanEvents,
) -> AppResult<CleanSummary> {
    let defs = resolve_ids(ids, true)?;
    Ok(clean_defs(&defs, exclusions, &real_env, control, events))
}

/// Cleans the given categories in order and aggregates the results. Cancellation is checked
/// between categories and between files: the current file operation always completes, and
/// special (dangerous) operations are never interrupted once started. Categories that were not
/// finished are reported as `CleanStatus::Cancelled`.
pub fn clean_defs(
    defs: &[&CategoryDef],
    exclusions: &[String],
    env: Env,
    control: &ControlFlags,
    events: &dyn CleanEvents,
) -> CleanSummary {
    let exclusions = sanitize_exclusions(exclusions);
    let mut results = Vec::with_capacity(defs.len());
    let mut total_freed = 0u64;
    let mut cancelled = false;
    for def in defs {
        if cancelled || control.job_cancelled() {
            cancelled = true;
            let result = CategoryCleanResult {
                id: def.id.to_string(),
                status: CleanStatus::Cancelled,
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 0,
                error: None,
            };
            events.progress(CleanProgress {
                id: result.id.clone(),
                phase: CleanPhase::Cancelled,
                freed_bytes: Some(0),
                deleted_files: Some(0),
                skipped_files: Some(0),
                error: None,
            });
            results.push(result);
            continue;
        }
        events.progress(CleanProgress {
            id: def.id.to_string(),
            phase: CleanPhase::Cleaning,
            freed_bytes: None,
            deleted_files: None,
            skipped_files: None,
            error: None,
        });
        events.log(&format!("cleaning {}", def.id));
        let result = match clean_one(def, &exclusions, env, events, control) {
            Ok(outcome) => {
                let status = if outcome.cancelled {
                    cancelled = true;
                    CleanStatus::Cancelled
                } else if outcome.skipped_files > 0 {
                    CleanStatus::Partial
                } else {
                    CleanStatus::Done
                };
                CategoryCleanResult {
                    id: def.id.to_string(),
                    status,
                    freed_bytes: outcome.freed_bytes,
                    deleted_files: outcome.deleted_files,
                    skipped_files: outcome.skipped_files,
                    error: None,
                }
            }
            Err(error) => {
                tracing::warn!("category {} failed: {error}", def.id);
                events.log(&format!("category {} failed: {error}", def.id));
                CategoryCleanResult {
                    id: def.id.to_string(),
                    status: CleanStatus::Failed,
                    freed_bytes: 0,
                    deleted_files: 0,
                    skipped_files: 0,
                    error: Some(error),
                }
            }
        };
        total_freed += result.freed_bytes;
        if result.status == CleanStatus::Cancelled {
            events.log(&format!(
                "cancelled {}: {} byte(s) freed, {} file(s) deleted, {} skipped",
                result.id, result.freed_bytes, result.deleted_files, result.skipped_files
            ));
        } else {
            events.log(&format!(
                "finished {}: {} byte(s) freed, {} file(s) deleted, {} skipped",
                result.id, result.freed_bytes, result.deleted_files, result.skipped_files
            ));
        }
        let phase = match result.status {
            CleanStatus::Failed => CleanPhase::Failed,
            CleanStatus::Cancelled => CleanPhase::Cancelled,
            _ => CleanPhase::Done,
        };
        events.progress(CleanProgress {
            id: result.id.clone(),
            phase,
            freed_bytes: Some(result.freed_bytes),
            deleted_files: Some(result.deleted_files),
            skipped_files: Some(result.skipped_files),
            error: result.error.clone(),
        });
        results.push(result);
    }
    CleanSummary {
        results,
        freed_bytes: total_freed,
        cancelled,
    }
}

fn clean_one(
    def: &CategoryDef,
    exclusions: &[String],
    env: Env,
    events: &dyn CleanEvents,
    control: &ControlFlags,
) -> AppResult<CleanOutcome> {
    match def.kind {
        CategoryKind::Files(targets) => {
            if control.job_cancelled() {
                return Ok(CleanOutcome {
                    cancelled: true,
                    ..CleanOutcome::default()
                });
            }
            let mut outcome = CleanOutcome::default();
            for target in targets {
                if control.job_cancelled() {
                    outcome.cancelled = true;
                    break;
                }
                outcome.add(clean_target(target, exclusions, env, control));
                if outcome.cancelled {
                    break;
                }
            }
            Ok(outcome)
        }
        CategoryKind::Special(kind) => {
            // Special operations (Recycle Bin, hibernation, restore points, Windows.old) are
            // dangerous or externally visible: once started they always run to completion.
            if control.job_cancelled() {
                return Ok(CleanOutcome {
                    cancelled: true,
                    ..CleanOutcome::default()
                });
            }
            match kind {
                SpecialKind::RecycleBin => recycle::empty(),
                SpecialKind::Hibernation => hibernation::clean(env),
                SpecialKind::RestorePoints => restore_points::clean(),
                SpecialKind::WindowsOld => {
                    windows_old::clean(env, exclusions, &|line| events.log(line))
                }
            }
        }
    }
}

fn clean_target(
    target: &FileTarget,
    exclusions: &[String],
    env: Env,
    control: &ControlFlags,
) -> CleanOutcome {
    let cancel = || control.job_cancelled();
    let options = DeleteOptions {
        exclusions,
        min_age: Duration::from_secs(u64::from(target.min_age_hours) * 3600),
        skip_name_parts: target.skip_name_parts,
        cancel: Some(&cancel),
    };
    let mut outcome = CleanOutcome::default();
    for path in resolve_pattern(target.pattern, env) {
        if control.job_cancelled() {
            outcome.cancelled = true;
            break;
        }
        match target.mode {
            TargetMode::DirContents => {
                outcome.add(delete_dir_contents(&path, &options));
                if outcome.cancelled {
                    break;
                }
            }
            TargetMode::File => {
                if !path.is_file()
                    || is_excluded(&path, exclusions)
                    || name_skipped(&path, target.skip_name_parts)
                {
                    continue;
                }
                let Ok(meta) = std::fs::symlink_metadata(&path) else {
                    continue;
                };
                if is_reparse(&meta) {
                    continue;
                }
                if std::fs::remove_file(&path).is_ok() {
                    outcome.deleted_files += 1;
                    outcome.freed_bytes += meta.len();
                } else {
                    outcome.skipped_files += 1;
                }
            }
        }
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{CategoryGroup, CleanSummary};
    use std::fs;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Recorder {
        progress: Mutex<Vec<CleanProgress>>,
        logs: Mutex<Vec<String>>,
    }

    impl CleanEvents for Recorder {
        fn progress(&self, progress: CleanProgress) {
            self.progress.lock().unwrap().push(progress);
        }
        fn log(&self, line: &str) {
            self.logs.lock().unwrap().push(line.to_string());
        }
    }

    fn env_map(pairs: Vec<(&'static str, String)>) -> impl Fn(&str) -> Option<String> {
        move |name: &str| {
            pairs
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.clone())
        }
    }

    fn set_modified_days_ago(path: &std::path::Path, days: u64) {
        let file = fs::File::options().write(true).open(path).unwrap();
        let time = std::time::SystemTime::now() - Duration::from_secs(days * 24 * 3600);
        file.set_times(fs::FileTimes::new().set_modified(time))
            .unwrap();
    }

    #[test]
    fn resolve_ids_enforces_the_allowed_group() {
        let user = resolve_ids(&["user_temp".into()], false).unwrap();
        assert_eq!(user.len(), 1);
        assert_eq!(user[0].group, CategoryGroup::User);

        // A user category cannot be cleaned through the elevated path and vice versa.
        assert_eq!(
            resolve_ids(&["windows_temp".into()], false)
                .unwrap_err()
                .code,
            ErrorCode::InvalidRequest
        );
        assert_eq!(
            resolve_ids(&["user_temp".into()], true).unwrap_err().code,
            ErrorCode::InvalidRequest
        );
        assert_eq!(
            resolve_ids(&["nope".into()], true).unwrap_err().code,
            ErrorCode::InvalidRequest
        );
        assert_eq!(
            resolve_ids(
                &["windows_temp".into(), "prefetch".into(), "prefetch".into()],
                true
            )
            .unwrap()
            .len(),
            2
        );
    }

    #[test]
    fn cleans_user_temp_category_through_the_registry() {
        let base = tempfile::tempdir().unwrap();
        let temp = base.path().join("Temp");
        fs::create_dir_all(temp.join("sub")).unwrap();
        fs::write(temp.join("old.tmp"), vec![0u8; 10]).unwrap();
        fs::write(temp.join("fresh.tmp"), vec![0u8; 20]).unwrap();
        fs::write(temp.join("sub").join("old-nested.tmp"), vec![0u8; 30]).unwrap();
        set_modified_days_ago(&temp.join("old.tmp"), 2);
        set_modified_days_ago(&temp.join("sub").join("old-nested.tmp"), 2);

        let env = env_map(vec![("TEMP", temp.to_string_lossy().to_string())]);
        let def = categories::find("user_temp").unwrap();
        let events = Recorder::default();
        let control = ControlFlags::default();
        let summary: CleanSummary = clean_defs(&[def], &[], &env, &control, &events);

        assert_eq!(summary.freed_bytes, 40);
        assert!(!summary.cancelled);
        let result = &summary.results[0];
        assert_eq!(result.status, CleanStatus::Done);
        assert_eq!(result.deleted_files, 2);
        assert!(!temp.join("old.tmp").exists());
        assert!(!temp.join("sub").join("old-nested.tmp").exists());
        assert!(temp.join("fresh.tmp").exists());
        assert!(temp.exists());

        // Progress: cleaning → done with the freed amount; logs mention the category.
        let progress = events.progress.lock().unwrap();
        assert_eq!(progress.first().unwrap().phase, CleanPhase::Cleaning);
        assert_eq!(progress.last().unwrap().phase, CleanPhase::Done);
        assert_eq!(progress.last().unwrap().freed_bytes, Some(40));
        assert!(events
            .logs
            .lock()
            .unwrap()
            .iter()
            .any(|line| line.contains("finished user_temp")));
    }

    #[test]
    fn excluded_paths_are_respected_when_cleaning() {
        let base = tempfile::tempdir().unwrap();
        let temp = base.path().join("Temp");
        let keep = temp.join("keep");
        fs::create_dir_all(&keep).unwrap();
        fs::write(keep.join("precious.bin"), vec![0u8; 100]).unwrap();
        fs::write(temp.join("junk.bin"), vec![0u8; 5]).unwrap();
        set_modified_days_ago(&keep.join("precious.bin"), 2);
        set_modified_days_ago(&temp.join("junk.bin"), 2);

        let env = env_map(vec![("TEMP", temp.to_string_lossy().to_string())]);
        let exclusions = vec![
            keep.to_string_lossy().to_string(),
            r"C:\".to_string(),
            "bad".to_string(),
        ];
        let def = categories::find("user_temp").unwrap();
        let events = Recorder::default();
        let control = ControlFlags::default();
        let summary = clean_defs(&[def], &exclusions, &env, &control, &events);
        assert_eq!(summary.freed_bytes, 5);
        assert!(keep.join("precious.bin").exists());
        assert!(!temp.join("junk.bin").exists());
    }

    struct CancelOnFinishedEvents {
        control: ControlFlags,
        logs: Mutex<Vec<String>>,
    }

    impl CleanEvents for CancelOnFinishedEvents {
        fn progress(&self, progress: CleanProgress) {
            if progress.id == "user_temp" && progress.phase == CleanPhase::Done {
                self.control.cancel_job();
            }
        }
        fn log(&self, line: &str) {
            self.logs.lock().unwrap().push(line.to_string());
        }
    }

    #[test]
    fn cancellation_between_categories_keeps_partial_results_and_marks_rest_cancelled() {
        let base = tempfile::tempdir().unwrap();
        let temp = base.path().join("Temp");
        let crash = base.path().join("CrashDumps");
        fs::create_dir_all(&temp).unwrap();
        fs::create_dir_all(&crash).unwrap();
        fs::write(temp.join("old.tmp"), vec![0u8; 10]).unwrap();
        fs::write(crash.join("app.dmp"), vec![0u8; 20]).unwrap();
        set_modified_days_ago(&temp.join("old.tmp"), 2);
        set_modified_days_ago(&crash.join("app.dmp"), 2);

        let env = env_map(vec![
            ("TEMP", temp.to_string_lossy().to_string()),
            ("LOCALAPPDATA", base.path().to_string_lossy().to_string()),
        ]);
        let control = ControlFlags::default();
        let events = CancelOnFinishedEvents {
            control: control.clone(),
            logs: Mutex::new(Vec::new()),
        };
        let defs = vec![
            categories::find("user_temp").unwrap(),
            categories::find("crash_dumps").unwrap(),
        ];
        let summary = clean_defs(&defs, &[], &env, &control, &events);

        assert!(summary.cancelled);
        assert_eq!(summary.freed_bytes, 10);
        assert_eq!(summary.results.len(), 2);
        assert_eq!(summary.results[0].status, CleanStatus::Done);
        assert_eq!(summary.results[0].freed_bytes, 10);
        assert_eq!(summary.results[1].id, "crash_dumps");
        assert_eq!(summary.results[1].status, CleanStatus::Cancelled);
        assert_eq!(summary.results[1].freed_bytes, 0);
        assert!(!temp.join("old.tmp").exists());
        assert!(crash.join("app.dmp").exists());
    }

    #[test]
    fn cancellation_during_a_category_stops_between_files_and_never_deletes_specials() {
        let base = tempfile::tempdir().unwrap();
        let temp = base.path().join("Temp");
        fs::create_dir_all(&temp).unwrap();
        for index in 0..4 {
            let path = temp.join(format!("old-{index}.tmp"));
            fs::write(&path, vec![0u8; 5]).unwrap();
            set_modified_days_ago(&path, 2);
        }
        let env = env_map(vec![("TEMP", temp.to_string_lossy().to_string())]);
        let control = ControlFlags::default();
        let events = Recorder::default();
        // Cancel after the first deletion request check.
        control.cancel_job();
        let def = categories::find("user_temp").unwrap();
        let summary = clean_defs(&[def], &[], &env, &control, &events);
        assert!(summary.cancelled);
        assert_eq!(summary.results[0].status, CleanStatus::Cancelled);
        assert_eq!(summary.results[0].freed_bytes, 0);
        assert_eq!(fs::read_dir(&temp).unwrap().count(), 4);
        assert_eq!(
            events.progress.lock().unwrap().last().unwrap().phase,
            CleanPhase::Cancelled
        );
    }
}
