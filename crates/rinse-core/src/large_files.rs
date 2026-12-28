//! Largest-files tool: scans fixed drives for files at or above a size threshold and moves the
//! selected ones to the Recycle Bin. User files only: system locations, reparse points and
//! hidden+system files are skipped, and every path is validated again before deletion.

use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime};

use chrono::{DateTime, SecondsFormat, Utc};

use crate::delete::{
    file_attributes, is_reparse, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_ATTRIBUTE_SYSTEM,
};
use crate::errors::{AppError, AppResult, ErrorCode};
use crate::exclusions::{is_under, normalize_path, sanitize_exclusions};

/// `FILE_ATTRIBUTE_DIRECTORY` from winnt.h.
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
use crate::hibernation::system_drive;
use crate::model::{
    LargeDeleteFailure, LargeDeleteSummary, LargeFile, LargeScanProgress, LargeScanResult,
};
use crate::recycle;
use crate::scan::Env;

/// Maximum number of files returned by a scan (the largest ones).
pub const LARGE_FILE_LIMIT: usize = 500;
pub const DEFAULT_THRESHOLD_MB: u64 = 100;
pub const MAX_THRESHOLD_MB: u64 = 1_048_576;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

/// Sink for throttled scan progress updates (at most ~4 per second).
pub trait LargeScanEvents: Send + Sync {
    fn progress(&self, progress: LargeScanProgress);
}

/// Sink that ignores progress.
pub struct NoLargeScanEvents;

impl LargeScanEvents for NoLargeScanEvents {
    fn progress(&self, _progress: LargeScanProgress) {}
}

pub fn bytes_from_mb(min_size_mb: u64) -> u64 {
    min_size_mb.saturating_mul(1024 * 1024)
}

fn format_rfc3339(time: SystemTime) -> String {
    let datetime: DateTime<Utc> = time.into();
    datetime.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Fixed local drives (`DRIVE_FIXED`) currently present on the system.
#[cfg(windows)]
pub fn fixed_drives() -> Vec<PathBuf> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};

    /// `DRIVE_FIXED` from winbase.h.
    const DRIVE_FIXED: u32 = 3;

    let mask = unsafe { GetLogicalDrives() };
    let mut roots = Vec::new();
    for index in 0..26u32 {
        if mask & (1 << index) == 0 {
            continue;
        }
        let letter = (b'A' + index as u8) as char;
        let root = format!("{letter}:\\");
        let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) };
        if drive_type == DRIVE_FIXED {
            roots.push(PathBuf::from(root));
        }
    }
    roots
}

#[cfg(not(windows))]
pub fn fixed_drives() -> Vec<PathBuf> {
    Vec::new()
}

fn is_fixed_drive_root(root: &str) -> bool {
    fixed_drives()
        .iter()
        .any(|drive| drive.to_string_lossy().eq_ignore_ascii_case(root))
}

/// Normalized directories the large-file scan never enters and never deletes from.
pub fn protected_dirs(env: Env) -> Vec<String> {
    let mut roots: Vec<String> = Vec::new();
    let mut push = |raw: String| {
        if let Some(normalized) = normalize_path(&raw) {
            if !roots.contains(&normalized) {
                roots.push(normalized);
            }
        }
    };
    for variable in [
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
    ] {
        if let Some(value) = env(variable) {
            push(value);
        }
    }
    if let Some(drive) = system_drive(env) {
        for name in [
            "$Recycle.Bin",
            "System Volume Information",
            "Recovery",
            "PerfLogs",
            "MSOCache",
            "Documents and Settings",
            "Windows.old",
            "$WINDOWS.~BT",
            "$WINDOWS.~WS",
        ] {
            push(drive.join(name).to_string_lossy().into_owned());
        }
    }
    roots
}

fn is_under_any(normalized: &str, dirs: &[String]) -> bool {
    dirs.iter().any(|dir| is_under(normalized, dir))
}

/// Maximum number of worker threads used for the directory walk.
const MAX_WORKERS: usize = 8;
/// How many files a worker counts locally before adding them to the shared progress counter and
/// checking for cancellation / emitting progress.
const WORKER_BATCH: u64 = 512;

/// Converts a Windows FILETIME (100 ns ticks since 1601) into an RFC 3339 UTC timestamp.
fn filetime_to_rfc3339(filetime: u64) -> Option<String> {
    if filetime == 0 {
        return None;
    }
    const FILETIME_UNIX_EPOCH_OFFSET: u64 = 11_644_473_600;
    let unix_seconds = (filetime / 10_000_000).checked_sub(FILETIME_UNIX_EPOCH_OFFSET)?;
    let time = std::time::UNIX_EPOCH.checked_add(Duration::from_secs(unix_seconds))?;
    Some(format_rfc3339(time))
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Directories waiting to be walked, plus the number of directories that are queued or being
/// walked right now (the walk is finished when it reaches zero).
struct QueueState {
    dirs: VecDeque<PathBuf>,
    pending: usize,
}

/// State shared by all directory-walk workers.
struct SharedScan<'a> {
    queue: Mutex<QueueState>,
    ready: Condvar,
    min_bytes: u64,
    exclusions: &'a [String],
    protected: &'a [String],
    cancel: &'a AtomicBool,
    cancelled: AtomicBool,
    events: &'a dyn LargeScanEvents,
    last_emit: Mutex<Instant>,
    scanned_files: AtomicU64,
    total_found: AtomicU64,
}

impl SharedScan<'_> {
    /// Pops the next directory to walk; blocks while other workers are still busy and returns
    /// `None` when the whole walk is done or cancelled.
    fn next_dir(&self) -> Option<PathBuf> {
        let mut state = lock(&self.queue);
        loop {
            if self.cancelled.load(Ordering::Relaxed) {
                return None;
            }
            if self.cancel.load(Ordering::Relaxed) {
                self.mark_cancelled(&mut state);
                return None;
            }
            if let Some(dir) = state.dirs.pop_front() {
                return Some(dir);
            }
            if state.pending == 0 {
                return None;
            }
            state = self
                .ready
                .wait(state)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }

    fn push_dir(&self, dir: PathBuf) {
        let mut state = lock(&self.queue);
        state.dirs.push_back(dir);
        state.pending += 1;
        drop(state);
        self.ready.notify_one();
    }

    fn finish_dir(&self) {
        let mut state = lock(&self.queue);
        state.pending = state.pending.saturating_sub(1);
        if state.pending == 0 {
            drop(state);
            self.ready.notify_all();
        }
    }

    fn mark_cancelled(&self, state: &mut QueueState) {
        self.cancelled.store(true, Ordering::SeqCst);
        state.dirs.clear();
        state.pending = 0;
        self.ready.notify_all();
    }

    fn check_cancel(&self) -> bool {
        if self.cancelled.load(Ordering::Relaxed) {
            return true;
        }
        if self.cancel.load(Ordering::Relaxed) {
            let mut state = lock(&self.queue);
            self.mark_cancelled(&mut state);
            return true;
        }
        false
    }

    /// Emits a throttled progress update (at most one every [`PROGRESS_INTERVAL`]).
    fn emit_progress(&self, current_dir: &str, force: bool) {
        if !force {
            let Ok(mut last) = self.last_emit.try_lock() else {
                return;
            };
            if last.elapsed() < PROGRESS_INTERVAL {
                return;
            }
            *last = Instant::now();
        } else if let Ok(mut last) = self.last_emit.lock() {
            *last = Instant::now();
        }
        self.events.progress(LargeScanProgress {
            scanned_files: self.scanned_files.load(Ordering::Relaxed),
            found: self.total_found.load(Ordering::Relaxed),
            current_dir: current_dir.to_string(),
        });
    }

    /// Returns true when a child directory must be skipped because of the user's exclusions or a
    /// protected location.
    fn dir_is_skipped(&self, path: &Path) -> bool {
        let Some(normalized) = normalize_path(&path.to_string_lossy()) else {
            return false;
        };
        is_under_any(&normalized, self.exclusions) || is_under_any(&normalized, self.protected)
    }
}

/// What one worker thread accumulates locally.
#[derive(Default)]
struct WorkerLocal {
    found: Vec<LargeFile>,
    scanned: u64,
}

impl WorkerLocal {
    /// Adds locally counted files to the shared progress counter and checks for cancellation.
    fn flush(&mut self, shared: &SharedScan) -> bool {
        if self.scanned > 0 {
            shared
                .scanned_files
                .fetch_add(self.scanned, Ordering::Relaxed);
            self.scanned = 0;
        }
        shared.check_cancel()
    }

    fn record(&mut self, shared: &SharedScan, file: LargeFile) {
        shared.total_found.fetch_add(1, Ordering::Relaxed);
        self.found.push(file);
    }
}

/// Walks the queue until it is empty or the scan is cancelled.
fn run_worker(shared: &SharedScan, local: &mut WorkerLocal) {
    while let Some(dir) = shared.next_dir() {
        walk_dir(shared, local, &dir);
        shared.finish_dir();
        if shared.check_cancel() {
            break;
        }
    }
    local.flush(shared);
}

/// Walks `dir` with one directory enumeration per folder: names, attributes, sizes and write
/// times come straight from `FindFirstFileExW` / `FindNextFileW`, so no file is opened, no extra
/// `stat` call is made per entry and antivirus filters are not triggered for every file. Paths
/// are only built for subdirectories and for files that pass the size filter.
///
/// Reparse points, hidden+system entries, excluded folders and protected locations are skipped.
#[cfg(windows)]
fn walk_dir(shared: &SharedScan, local: &mut WorkerLocal, dir: &Path) {
    use std::os::windows::ffi::OsStringExt;

    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        FindClose, FindExInfoBasic, FindExSearchNameMatch, FindFirstFileExW, FindNextFileW,
        FIND_FIRST_EX_FLAGS, FIND_FIRST_EX_LARGE_FETCH, WIN32_FIND_DATAW,
    };

    if shared.check_cancel() {
        return;
    }
    let dir_text = dir.to_string_lossy().into_owned();

    // `\\?\C:\dir\*` — verbatim form so directories longer than MAX_PATH are enumerated too.
    let trimmed = dir_text.trim_end_matches('\\');
    let mut search: Vec<u16> = Vec::with_capacity(trimmed.len() + 6);
    search.extend(r"\\?\".encode_utf16());
    search.extend(trimmed.encode_utf16());
    search.push(b'\\' as u16);
    search.push(b'*' as u16);
    search.push(0);

    let mut data = WIN32_FIND_DATAW::default();
    let handle = match unsafe {
        FindFirstFileExW(
            PCWSTR(search.as_ptr()),
            FindExInfoBasic,
            &mut data as *mut WIN32_FIND_DATAW as *mut core::ffi::c_void,
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_FLAGS(FIND_FIRST_EX_LARGE_FETCH.0),
        )
    } {
        Ok(handle) => handle,
        // Empty directory or no access: nothing to scan here.
        Err(_) => return,
    };

    loop {
        let name_len = data
            .cFileName
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(data.cFileName.len());
        let name_wide = &data.cFileName[..name_len];
        let attrs = data.dwFileAttributes;
        let is_reparse = attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0;
        let hidden_system = attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
            == (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM);

        // "." and ".." are not real entries; reparse points are never followed; hidden+system
        // entries (pagefile.sys, $Recycle.Bin, System Volume Information, …) are skipped.
        if !matches!(name_wide, [46] | [46, 46]) && !is_reparse && !hidden_system {
            if attrs & FILE_ATTRIBUTE_DIRECTORY != 0 {
                let path = dir.join(std::ffi::OsString::from_wide(name_wide));
                if !shared.dir_is_skipped(&path) {
                    shared.push_dir(path);
                }
            } else {
                local.scanned += 1;
                if local.scanned >= WORKER_BATCH {
                    if local.flush(shared) {
                        break;
                    }
                    shared.emit_progress(&dir_text, false);
                }
                let size = (u64::from(data.nFileSizeHigh) << 32) | u64::from(data.nFileSizeLow);
                if size >= shared.min_bytes {
                    let path = dir.join(std::ffi::OsString::from_wide(name_wide));
                    let filetime = (u64::from(data.ftLastWriteTime.dwHighDateTime) << 32)
                        | u64::from(data.ftLastWriteTime.dwLowDateTime);
                    local.record(
                        shared,
                        LargeFile {
                            path: path.to_string_lossy().into_owned(),
                            size_bytes: size,
                            modified: filetime_to_rfc3339(filetime),
                        },
                    );
                }
            }
        }

        if unsafe { FindNextFileW(handle, &mut data) }.is_err() {
            break;
        }
    }
    let _ = unsafe { FindClose(handle) };
}

/// Portable fallback for non-Windows targets (on Windows the fast `FindFirstFileExW` walker is
/// always used).
#[cfg(not(windows))]
fn walk_dir(shared: &SharedScan, local: &mut WorkerLocal, dir: &Path) {
    if shared.check_cancel() {
        return;
    }
    let dir_text = dir.to_string_lossy().into_owned();
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse(&meta) || meta.file_type().is_symlink() {
            continue;
        }
        let attrs = file_attributes(&meta);
        if attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
            == (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
        {
            continue;
        }
        let file_type = meta.file_type();
        if file_type.is_dir() {
            if !shared.dir_is_skipped(&path) {
                shared.push_dir(path);
            }
        } else if file_type.is_file() {
            local.scanned += 1;
            if local.scanned >= WORKER_BATCH {
                if local.flush(shared) {
                    return;
                }
                shared.emit_progress(&dir_text, false);
            }
            if meta.len() >= shared.min_bytes {
                local.record(
                    shared,
                    LargeFile {
                        path: path.to_string_lossy().into_owned(),
                        size_bytes: meta.len(),
                        modified: meta.modified().ok().map(format_rfc3339),
                    },
                );
            }
        }
    }
}

fn worker_count() -> usize {
    std::thread::available_parallelism()
        .map(|parallelism| parallelism.get())
        .unwrap_or(4)
        .clamp(2, MAX_WORKERS)
}

/// Scans `roots` for regular files of at least `min_bytes` using a small pool of workers that
/// pull directories from a shared queue. Shared by the public scan and tests; `protected` holds
/// normalized directories to skip.
pub fn scan_roots_min(
    roots: &[PathBuf],
    min_bytes: u64,
    exclusions: &[String],
    protected: &[String],
    cancel: &AtomicBool,
    events: &dyn LargeScanEvents,
) -> AppResult<LargeScanResult> {
    let exclusions = sanitize_exclusions(exclusions);
    let dirs: VecDeque<PathBuf> = roots.iter().filter(|root| root.is_dir()).cloned().collect();
    let pending = dirs.len();
    let shared = SharedScan {
        queue: Mutex::new(QueueState { dirs, pending }),
        ready: Condvar::new(),
        min_bytes,
        exclusions: &exclusions,
        protected,
        cancel,
        cancelled: AtomicBool::new(false),
        events,
        last_emit: Mutex::new(Instant::now() - PROGRESS_INTERVAL),
        scanned_files: AtomicU64::new(0),
        total_found: AtomicU64::new(0),
    };

    let workers = worker_count();
    let locals: Vec<WorkerLocal> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(workers.saturating_sub(1));
        for _ in 0..workers.saturating_sub(1) {
            handles.push(scope.spawn(|| {
                let mut local = WorkerLocal::default();
                run_worker(&shared, &mut local);
                local
            }));
        }
        let mut main_local = WorkerLocal::default();
        run_worker(&shared, &mut main_local);
        let mut all = vec![main_local];
        for handle in handles {
            if let Ok(local) = handle.join() {
                all.push(local);
            }
        }
        all
    });

    if shared.cancelled.load(Ordering::SeqCst) || cancel.load(Ordering::SeqCst) {
        return Err(AppError::new(ErrorCode::LargeScanCancelled));
    }

    let mut files: Vec<LargeFile> = Vec::new();
    for local in locals {
        files.extend(local.found);
    }
    let total_found = files.len() as u64;
    let total_bytes: u64 = files.iter().map(|file| file.size_bytes).sum();
    let scanned_files = shared.scanned_files.load(Ordering::Relaxed);
    events.progress(LargeScanProgress {
        scanned_files,
        found: total_found,
        current_dir: String::new(),
    });

    let truncated = total_found > LARGE_FILE_LIMIT as u64;
    files.sort_by(|a, b| {
        b.size_bytes
            .cmp(&a.size_bytes)
            .then_with(|| a.path.to_lowercase().cmp(&b.path.to_lowercase()))
    });
    files.truncate(LARGE_FILE_LIMIT);
    Ok(LargeScanResult {
        files,
        total_found,
        total_bytes,
        scanned_files,
        truncated,
    })
}

/// Scans all fixed drives for files of at least `min_size_mb` megabytes.
pub fn scan_large_files(
    min_size_mb: u64,
    exclusions: &[String],
    env: Env,
    cancel: &AtomicBool,
    events: &dyn LargeScanEvents,
) -> AppResult<LargeScanResult> {
    let roots = fixed_drives();
    let protected = protected_dirs(env);
    scan_roots_min(
        &roots,
        bytes_from_mb(min_size_mb),
        exclusions,
        &protected,
        cancel,
        events,
    )
}

fn not_allowed(path: &Path, reason: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::PathNotAllowed,
        format!("{}: {reason}", path.display()),
    )
}

/// Strips the `\\?\` verbatim prefix from a canonicalized drive path, leaving the ordinary
/// `C:\…` form that the Shell accepts. Non-drive paths are returned unchanged.
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.to_ascii_uppercase().starts_with("UNC\\") => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// Normalized form of a canonicalized path; `None` for UNC, volume and other non-drive paths.
fn canonical_to_normalized(path: &Path) -> Option<String> {
    let text = path.to_string_lossy();
    let stripped = text.strip_prefix(r"\\?\").unwrap_or(&text);
    normalize_path(stripped)
}

/// Expands 8.3 short names in `path` to their long names in place. Unlike `fs::canonicalize`,
/// this never resolves junctions or symlinks to a different location.
#[cfg(windows)]
fn expand_short_names(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetLongPathNameW;

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut buffer = vec![0u16; 1024];
    let len = unsafe { GetLongPathNameW(PCWSTR(wide.as_ptr()), Some(&mut buffer)) };
    if len == 0 || len as usize >= buffer.len() {
        return None;
    }
    Some(String::from_utf16_lossy(&buffer[..len as usize]))
}

#[cfg(not(windows))]
fn expand_short_names(_path: &Path) -> Option<String> {
    None
}

/// Long-name form of a normalized directory: 8.3 short names written in a protected folder or an
/// exclusion are expanded in place (junctions are NOT followed, so a legacy junction such as
/// `C:\Documents and Settings` stays what it is instead of turning into `C:\Users`). Missing
/// folders keep their normalized text.
fn long_name_dir(dir: &str) -> String {
    let candidate = if dir.len() == 2 && dir.ends_with(':') {
        format!("{dir}\\")
    } else {
        dir.to_string()
    };
    expand_short_names(Path::new(&candidate))
        .and_then(|text| normalize_path(&text))
        .unwrap_or_else(|| dir.to_string())
}

fn long_name_dirs(dirs: &[String]) -> Vec<String> {
    dirs.iter().map(|dir| long_name_dir(dir)).collect()
}

/// True when any component of `path` — the file itself or one of its parent folders — is a
/// reparse point (junction, symlink, mount point). Fails when a component cannot be inspected.
fn has_reparse_component(path: &Path) -> std::io::Result<bool> {
    for ancestor in path.ancestors() {
        let meta = fs::symlink_metadata(ancestor)?;
        if is_reparse(&meta) || meta.file_type().is_symlink() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Re-validates a path right before it is moved to the Recycle Bin and returns the verified
/// canonical path (ordinary `C:\…` form) that must be passed to the recycle call.
///
/// Checks, in order:
/// 1. the path is an absolute local path on a fixed drive and not a drive root;
/// 2. no component — the file or any parent folder — is a reparse point (a junction in a parent
///    directory is never followed);
/// 3. the target is an existing regular file that is not a hidden+system file;
/// 4. the real path (with 8.3 short names and any other aliases resolved by the filesystem) is
///    compared against the real protected locations and the real excluded folders.
///
/// `exclusions` must already be normalized (see [`sanitize_exclusions`]).
pub fn validate_delete_path(path: &Path, exclusions: &[String], env: Env) -> AppResult<PathBuf> {
    // 1) Lexical form: absolute drive path, not a root, on a fixed drive.
    let Some(normalized) = normalize_path(&path.to_string_lossy()) else {
        return Err(not_allowed(path, "not an absolute local path"));
    };
    if normalized.len() <= 2 {
        return Err(not_allowed(path, "drive roots cannot be deleted"));
    }
    let drive_root = format!("{}:\\", &normalized[..1]);
    if !is_fixed_drive_root(&drive_root) {
        return Err(not_allowed(path, "not a fixed drive"));
    }

    // 2) Reparse points anywhere in the path (junctions/symlinks in a parent folder included)
    //    are refused: `symlink_metadata` never follows them.
    let reparse = has_reparse_component(path).map_err(|err| {
        AppError::with_detail(
            ErrorCode::PathNotAllowed,
            format!("{}: {err}", path.display()),
        )
    })?;
    if reparse {
        return Err(not_allowed(path, "reparse points are not allowed"));
    }

    // 3) The target itself must be an existing, regular, non-hidden+system file.
    let meta = fs::symlink_metadata(path).map_err(|err| {
        AppError::with_detail(
            ErrorCode::PathNotAllowed,
            format!("{}: {err}", path.display()),
        )
    })?;
    if !meta.file_type().is_file() {
        return Err(not_allowed(path, "not a regular file"));
    }
    let attrs = file_attributes(&meta);
    if attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
        == (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
    {
        return Err(not_allowed(path, "hidden system files are not allowed"));
    }

    // 4) Resolve 8.3 short names and other aliases, then compare the real path with the real
    //    protected and excluded folders.
    let canonical = fs::canonicalize(path).map_err(|err| {
        AppError::with_detail(
            ErrorCode::PathNotAllowed,
            format!("{}: {err}", path.display()),
        )
    })?;
    let Some(canonical_norm) = canonical_to_normalized(&canonical) else {
        return Err(not_allowed(path, "not a local drive path"));
    };
    if is_under_any(&canonical_norm, &long_name_dirs(&protected_dirs(env))) {
        return Err(not_allowed(path, "protected system location"));
    }
    if is_under_any(&canonical_norm, &long_name_dirs(exclusions)) {
        return Err(not_allowed(path, "the folder is excluded"));
    }

    // The verified canonical path is what gets recycled. Names that ordinary Shell path parsing
    // would trim (a trailing dot or space) are refused instead of being recycled under a
    // different name.
    let ordinary = strip_verbatim_prefix(&canonical);
    let ambiguous = ordinary.components().any(|component| match component {
        std::path::Component::Normal(name) => {
            let text = name.to_string_lossy();
            text.is_empty() || text.ends_with('.') || text.ends_with(' ')
        }
        _ => false,
    });
    if ambiguous {
        return Err(not_allowed(path, "unsupported file name"));
    }
    Ok(ordinary)
}

/// Moves the given files to the Recycle Bin. Invalid, excluded or protected paths and files that
/// cannot be recycled are reported in `failed`; nothing is ever deleted permanently. The verified
/// canonical path returned by [`validate_delete_path`] is what gets recycled.
pub fn delete_large_files(paths: &[String], exclusions: &[String], env: Env) -> LargeDeleteSummary {
    let exclusions = sanitize_exclusions(exclusions);
    let mut summary = LargeDeleteSummary {
        moved: Vec::new(),
        failed: Vec::new(),
        moved_bytes: 0,
    };
    let mut seen: HashSet<String> = HashSet::new();
    for raw in paths {
        if !seen.insert(raw.to_lowercase()) {
            continue;
        }
        let path = PathBuf::from(raw);
        let result = validate_delete_path(&path, &exclusions, env).and_then(|verified| {
            let meta = fs::symlink_metadata(&verified)?;
            let file = LargeFile {
                path: verified.to_string_lossy().into_owned(),
                size_bytes: meta.len(),
                modified: meta.modified().ok().map(format_rfc3339),
            };
            recycle::move_to_recycle_bin(&verified)?;
            Ok(file)
        });
        match result {
            Ok(file) => {
                summary.moved_bytes += file.size_bytes;
                summary.moved.push(file);
            }
            Err(error) => {
                tracing::warn!("cannot move {raw} to the Recycle Bin: {error}");
                summary.failed.push(LargeDeleteFailure {
                    path: raw.clone(),
                    error,
                });
            }
        }
    }
    if !summary.moved.is_empty() || !summary.failed.is_empty() {
        tracing::info!(
            "large files: {} moved to the Recycle Bin ({} byte(s)), {} failed",
            summary.moved.len(),
            summary.moved_bytes,
            summary.failed.len()
        );
    }
    summary
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Recorder {
        events: Mutex<Vec<LargeScanProgress>>,
    }

    impl LargeScanEvents for Recorder {
        fn progress(&self, progress: LargeScanProgress) {
            self.events.lock().unwrap().push(progress);
        }
    }

    fn write_sized(path: &Path, len: usize) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, vec![b'x'; len]).unwrap();
    }

    #[test]
    fn finds_only_files_at_or_above_the_threshold_newest_first_ordering() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("drive");
        write_sized(&root.join("big.bin"), 100);
        write_sized(&root.join("nested").join("bigger.bin"), 300);
        write_sized(&root.join("nested").join("small.bin"), 10);
        write_sized(&root.join("equal.bin"), 50);
        let cancel = AtomicBool::new(false);
        let recorder = Recorder::default();

        let result = scan_roots_min(
            std::slice::from_ref(&root),
            50,
            &[],
            &[],
            &cancel,
            &recorder,
        )
        .unwrap();
        assert_eq!(result.total_found, 3);
        assert_eq!(result.total_bytes, 450);
        assert_eq!(result.scanned_files, 4);
        assert!(!result.truncated);
        let sizes: Vec<u64> = result.files.iter().map(|file| file.size_bytes).collect();
        assert_eq!(sizes, vec![300, 100, 50]);
        assert!(result.files[0].path.ends_with("bigger.bin"));
        assert!(result.files[0].modified.as_deref().unwrap().ends_with('Z'));
        assert!(!recorder.events.lock().unwrap().is_empty());
    }

    #[test]
    fn skips_excluded_and_protected_directories() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("drive");
        write_sized(&root.join("keep").join("keep.bin"), 500);
        write_sized(&root.join("Windows").join("system.bin"), 500);
        write_sized(&root.join("ok.bin"), 80);
        let exclusions = vec![root.join("keep").to_string_lossy().to_string()];
        let protected = vec![normalize_path(&root.join("Windows").to_string_lossy()).unwrap()];

        let cancel = AtomicBool::new(false);
        let result = scan_roots_min(
            &[root],
            50,
            &exclusions,
            &protected,
            &cancel,
            &NoLargeScanEvents,
        )
        .unwrap();
        assert_eq!(result.total_found, 1);
        assert!(result.files[0].path.ends_with("ok.bin"));
    }

    #[test]
    fn reports_truncation_and_keeps_the_largest_files() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("drive");
        fs::create_dir_all(&root).unwrap();
        let total = LARGE_FILE_LIMIT + 7;
        for index in 0..total {
            // File 0 is the smallest, file (total - 1) is the largest.
            write_sized(&root.join(format!("f{index:04}.bin")), 1 + (index % 50));
        }
        let cancel = AtomicBool::new(false);
        let result = scan_roots_min(&[root], 1, &[], &[], &cancel, &NoLargeScanEvents).unwrap();
        assert!(result.truncated);
        assert_eq!(result.total_found, total as u64);
        assert_eq!(result.files.len(), LARGE_FILE_LIMIT);
        // 500 of 507 files are returned, sorted largest first: the 50-byte file leads and only
        // four of the eleven 1-byte files survive the cut.
        assert_eq!(result.files[0].size_bytes, 50);
        assert!(result.files[0].path.ends_with("f0049.bin"));
        assert_eq!(
            result
                .files
                .iter()
                .filter(|file| file.size_bytes == 1)
                .count(),
            4
        );
        assert!(result
            .files
            .windows(2)
            .all(|pair| pair[0].size_bytes >= pair[1].size_bytes));
    }

    #[test]
    fn cancellation_stops_the_scan() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("drive");
        write_sized(&root.join("a.bin"), 100);
        let cancel = AtomicBool::new(true);
        let err = scan_roots_min(&[root], 1, &[], &[], &cancel, &NoLargeScanEvents).unwrap_err();
        assert_eq!(err.code, ErrorCode::LargeScanCancelled);
    }

    #[test]
    fn protected_dirs_cover_system_locations() {
        let env = |name: &str| match name {
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            "ProgramFiles" => Some(r"C:\Program Files".to_string()),
            "ProgramFiles(x86)" => Some(r"C:\Program Files (x86)".to_string()),
            "ProgramData" => Some(r"C:\ProgramData".to_string()),
            "SystemDrive" => Some("C:".to_string()),
            _ => None,
        };
        let roots = protected_dirs(&env);
        assert!(roots.contains(&r"c:\windows".to_string()));
        assert!(roots.contains(&r"c:\program files".to_string()));
        assert!(roots.contains(&r"c:\programdata".to_string()));
        assert!(roots.contains(&r"c:\$recycle.bin".to_string()));
        assert!(roots.contains(&r"c:\system volume information".to_string()));
        assert!(!roots.iter().any(|root| root == r"c:\users"));
    }

    #[test]
    fn delete_validation_rejects_unsafe_paths() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("drive");
        write_sized(&root.join("ok.bin"), 10);

        // Not absolute / patterns / drive roots are rejected before touching the disk.
        let env = |name: &str| match name {
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            "SystemDrive" => Some("C:".to_string()),
            _ => None,
        };
        assert_eq!(
            validate_delete_path(Path::new("relative.txt"), &[], &env)
                .unwrap_err()
                .code,
            ErrorCode::PathNotAllowed
        );
        assert_eq!(
            validate_delete_path(Path::new(r"C:\"), &[], &env)
                .unwrap_err()
                .code,
            ErrorCode::PathNotAllowed
        );
        assert_eq!(
            validate_delete_path(Path::new(r"C:\Windows\System32\kernel32.dll"), &[], &env)
                .unwrap_err()
                .code,
            ErrorCode::PathNotAllowed
        );
        assert_eq!(
            validate_delete_path(Path::new(r"C:\RinseMissingFile.bin"), &[], &env)
                .unwrap_err()
                .code,
            ErrorCode::PathNotAllowed
        );
        // Valid file on a fixed drive passes (the tempdir lives on a fixed drive).
        let file = root.join("ok.bin");
        validate_delete_path(&file, &[], &env).unwrap();

        // An excluded folder is refused even when the file itself is otherwise valid.
        let exclusions = sanitize_exclusions(&[root.to_string_lossy().to_string()]);
        let err = validate_delete_path(&file, &exclusions, &env).unwrap_err();
        assert_eq!(err.code, ErrorCode::PathNotAllowed);
        assert!(err.detail.unwrap_or_default().contains("excluded"));
    }

    #[test]
    fn valid_paths_are_returned_in_ordinary_canonical_form() {
        let base = tempfile::tempdir().unwrap();
        let file = base.path().join("mixed Case Name.bin");
        write_sized(&file, 10);
        let env = |name: &str| match name {
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            "SystemDrive" => Some("C:".to_string()),
            _ => None,
        };
        let verified = validate_delete_path(&file, &[], &env).unwrap();
        let text = verified.to_string_lossy();
        assert!(
            !text.starts_with(r"\\?\"),
            "verbatim prefix must be stripped: {text}"
        );
        assert!(text.ends_with("mixed Case Name.bin"));
        // The verified path is the canonical long-name form: 8.3 names in the temp directory
        // (for example RUNNER~1 on CI runners) are expanded.
        let expected = canonical_to_normalized(&fs::canonicalize(&file).unwrap()).unwrap();
        assert_eq!(
            normalize_path(&text),
            Some(expected),
            "the verified path points at the same file in canonical form"
        );
    }

    #[cfg(windows)]
    fn make_junction(link: &Path, target: &Path) {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J failed");
    }

    #[cfg(windows)]
    fn short_path(path: &Path) -> Option<PathBuf> {
        use std::os::windows::ffi::OsStrExt;

        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::GetShortPathNameW;

        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut buffer = vec![0u16; 1024];
        let len = unsafe { GetShortPathNameW(PCWSTR(wide.as_ptr()), Some(&mut buffer)) };
        if len == 0 || len as usize >= buffer.len() {
            return None;
        }
        Some(PathBuf::from(String::from_utf16_lossy(
            &buffer[..len as usize],
        )))
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_in_a_parent_directory_is_rejected_even_without_exclusions() {
        let base = tempfile::tempdir().unwrap();
        let keep = base.path().join("keep");
        write_sized(&keep.join("big.bin"), 50);
        let alias = base.path().join("alias");
        make_junction(&alias, &keep);

        let env = |name: &str| match name {
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            "SystemDrive" => Some("C:".to_string()),
            _ => None,
        };
        let through_junction = alias.join("big.bin");
        assert!(
            through_junction.is_file(),
            "the junction must resolve for the test"
        );

        // Without exclusions the junction ancestor is refused: reparse points are never followed.
        let err = validate_delete_path(&through_junction, &[], &env).unwrap_err();
        assert_eq!(err.code, ErrorCode::PathNotAllowed);
        assert!(err.detail.unwrap_or_default().contains("reparse"));

        // With the real folder excluded the aliased path is refused as well.
        let exclusions = sanitize_exclusions(&[keep.to_string_lossy().to_string()]);
        let err = validate_delete_path(&through_junction, &exclusions, &env).unwrap_err();
        assert_eq!(err.code, ErrorCode::PathNotAllowed);
        assert!(err.detail.unwrap_or_default().contains("reparse"));

        // The same file through the real folder is still valid (it is excluded there, though).
        let err = validate_delete_path(&keep.join("big.bin"), &exclusions, &env).unwrap_err();
        assert!(err.detail.unwrap_or_default().contains("excluded"));
        validate_delete_path(&keep.join("big.bin"), &[], &env).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn an_excluded_folder_with_a_different_short_name_is_still_excluded() {
        let base = tempfile::tempdir().unwrap();
        // Long folder name that receives an 8.3 alias when short names are enabled.
        let keep = base.path().join("Long Excluded Folder Name");
        let file = keep.join("A Long File Name.bin");
        write_sized(&file, 50);
        let Some(short_dir) = short_path(&keep) else {
            return;
        };
        let long_norm = normalize_path(&keep.to_string_lossy()).unwrap();
        let short_norm = normalize_path(&short_dir.to_string_lossy()).unwrap();
        if short_norm == long_norm {
            // 8.3 name generation is disabled on this volume: nothing to exercise here.
            return;
        }

        let env = |name: &str| match name {
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            "SystemDrive" => Some("C:".to_string()),
            _ => None,
        };
        let excluded_long = sanitize_exclusions(&[keep.to_string_lossy().to_string()]);
        let excluded_short = sanitize_exclusions(&[short_dir.to_string_lossy().to_string()]);

        // The 8.3 alias of the file resolves to the excluded real folder.
        let aliased_file = short_dir.join("A Long File Name.bin");
        assert!(aliased_file.is_file());
        let err = validate_delete_path(&aliased_file, &excluded_long, &env).unwrap_err();
        assert!(
            err.detail.unwrap_or_default().contains("excluded"),
            "8.3 alias must not bypass an exclusion given by its long name"
        );

        // And vice versa: an exclusion written with the 8.3 alias covers the long-name file.
        let err = validate_delete_path(&file, &excluded_short, &env).unwrap_err();
        assert!(err.detail.unwrap_or_default().contains("excluded"));
    }

    #[cfg(windows)]
    #[test]
    fn a_short_name_alias_of_a_protected_directory_is_rejected() {
        let base = tempfile::tempdir().unwrap();
        let program_files = base.path().join("Program Files");
        let file = program_files.join("app.bin");
        write_sized(&file, 50);
        let Some(short_dir) = short_path(&program_files) else {
            return;
        };
        if normalize_path(&short_dir.to_string_lossy())
            == normalize_path(&program_files.to_string_lossy())
        {
            // 8.3 name generation is disabled on this volume: nothing to exercise here.
            return;
        }
        let program_files_value = program_files.to_string_lossy().into_owned();
        let env = move |name: &str| match name {
            "ProgramFiles" => Some(program_files_value.clone()),
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            _ => None,
        };

        // The long path is inside the protected folder.
        let err = validate_delete_path(&file, &[], &env).unwrap_err();
        assert_eq!(err.code, ErrorCode::PathNotAllowed);
        assert!(err.detail.unwrap_or_default().contains("protected"));

        // The 8.3 alias of the same folder must be rejected as protected too.
        let aliased = short_dir.join("app.bin");
        assert!(aliased.is_file());
        assert_ne!(
            normalize_path(&aliased.to_string_lossy()),
            normalize_path(&file.to_string_lossy()),
            "the alias must differ lexically from the real path"
        );
        let err = validate_delete_path(&aliased, &[], &env).unwrap_err();
        assert_eq!(err.code, ErrorCode::PathNotAllowed);
        assert!(
            err.detail.unwrap_or_default().contains("protected"),
            "8.3 alias must not bypass the protected folder check"
        );
    }
}
