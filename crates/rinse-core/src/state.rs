//! Shared application state: busy slots that guarantee only one scan and one clean job run at a
//! time, plus the cancel flag of a running large-file scan.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::errors::{AppError, ErrorCode};

pub struct AppState {
    scanning: AtomicBool,
    job_running: AtomicBool,
    large_scan_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

/// Resets a busy flag on drop, so early returns and panics never leave the lock stuck.
pub struct BusyGuard<'a> {
    flag: &'a AtomicBool,
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

/// Holds the scan slot for a large-file scan and exposes its cancel flag.
pub struct LargeScanGuard<'a> {
    _busy: BusyGuard<'a>,
    cancel: Arc<AtomicBool>,
    slot: &'a Mutex<Option<Arc<AtomicBool>>>,
}

impl LargeScanGuard<'_> {
    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel)
    }
}

impl Drop for LargeScanGuard<'_> {
    fn drop(&mut self) {
        *lock(self.slot) = None;
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl AppState {
    pub fn new() -> Self {
        Self {
            scanning: AtomicBool::new(false),
            job_running: AtomicBool::new(false),
            large_scan_cancel: Mutex::new(None),
        }
    }

    /// Acquires the scan slot (junk scans and large-file scans). Fails while another scan or a
    /// clean job is running.
    pub fn begin_scan(&self) -> Result<BusyGuard<'_>, AppError> {
        if self.job_running.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::JobAlreadyRunning));
        }
        if self.scanning.swap(true, Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::JobAlreadyRunning));
        }
        Ok(BusyGuard {
            flag: &self.scanning,
        })
    }

    /// Acquires the clean-job slot. Fails while another scan or job is running.
    pub fn begin_job(&self) -> Result<BusyGuard<'_>, AppError> {
        if self.scanning.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::JobAlreadyRunning));
        }
        if self.job_running.swap(true, Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::JobAlreadyRunning));
        }
        Ok(BusyGuard {
            flag: &self.job_running,
        })
    }

    /// Acquires the scan slot for a large-file scan and registers its cancel flag.
    pub fn begin_large_scan(&self) -> Result<LargeScanGuard<'_>, AppError> {
        let busy = self.begin_scan()?;
        let cancel = Arc::new(AtomicBool::new(false));
        *lock(&self.large_scan_cancel) = Some(Arc::clone(&cancel));
        Ok(LargeScanGuard {
            _busy: busy,
            cancel,
            slot: &self.large_scan_cancel,
        })
    }

    /// Asks the running large-file scan to stop; returns true when one was running.
    pub fn cancel_large_scan(&self) -> bool {
        match lock(&self.large_scan_cancel).as_ref() {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    /// True while a scan (including a large-file scan) or a clean job is running.
    pub fn is_busy(&self) -> bool {
        self.scanning.load(Ordering::SeqCst) || self.job_running.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_scan_or_job_at_a_time() {
        let state = AppState::new();
        let scan = state.begin_scan().expect("first scan");
        assert_eq!(
            state.begin_scan().err().unwrap().code,
            ErrorCode::JobAlreadyRunning
        );
        assert_eq!(
            state.begin_job().err().unwrap().code,
            ErrorCode::JobAlreadyRunning
        );
        drop(scan);

        let job = state.begin_job().expect("job after scan released");
        assert_eq!(
            state.begin_scan().err().unwrap().code,
            ErrorCode::JobAlreadyRunning
        );
        assert_eq!(
            state.begin_job().err().unwrap().code,
            ErrorCode::JobAlreadyRunning
        );
        drop(job);

        assert!(state.begin_scan().is_ok());
    }

    #[test]
    fn is_busy_covers_scan_job_and_large_scan() {
        let state = AppState::new();
        assert!(!state.is_busy());

        let scan = state.begin_scan().expect("scan");
        assert!(state.is_busy());
        drop(scan);
        assert!(!state.is_busy());

        let job = state.begin_job().expect("job");
        assert!(state.is_busy());
        drop(job);
        assert!(!state.is_busy());

        let large = state.begin_large_scan().expect("large scan");
        assert!(state.is_busy());
        drop(large);
        assert!(!state.is_busy());
    }

    #[test]
    fn large_scan_cancel_flag_is_set_and_cleared() {
        let state = AppState::new();
        assert!(!state.cancel_large_scan());
        let guard = state.begin_large_scan().expect("large scan");
        let flag = guard.cancel_flag();
        assert!(!flag.load(Ordering::SeqCst));
        assert!(state.cancel_large_scan());
        assert!(flag.load(Ordering::SeqCst));
        assert!(state.begin_job().is_err());
        drop(guard);
        assert!(!state.cancel_large_scan());
        assert!(state.begin_job().is_ok());
    }
}
