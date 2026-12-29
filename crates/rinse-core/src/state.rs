//! Shared application state: busy slots that guarantee only one scan and one clean job run at a
//! time, plus cancellation flags shared with the elevated helper.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::errors::{AppError, ErrorCode};

/// Cancellation flags shared between a running scan/job and the commands (also across the
/// elevated helper pipe, where the helper receives `cancel` control messages).
#[derive(Clone, Default)]
pub struct ControlFlags {
    scan_cancel: Arc<AtomicBool>,
    job_cancel: Arc<AtomicBool>,
}

impl ControlFlags {
    pub fn cancel_scan(&self) {
        self.scan_cancel.store(true, Ordering::SeqCst);
    }

    pub fn cancel_job(&self) {
        self.job_cancel.store(true, Ordering::SeqCst);
    }

    /// Cancels both a running scan and a running job; used by the helper's single control channel.
    pub fn cancel_all(&self) {
        self.cancel_scan();
        self.cancel_job();
    }

    pub fn scan_cancelled(&self) -> bool {
        self.scan_cancel.load(Ordering::SeqCst)
    }

    pub fn job_cancelled(&self) -> bool {
        self.job_cancel.load(Ordering::SeqCst)
    }

    fn reset_scan(&self) {
        self.scan_cancel.store(false, Ordering::SeqCst);
    }

    fn reset_job(&self) {
        self.job_cancel.store(false, Ordering::SeqCst);
    }

    fn scan_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.scan_cancel)
    }
}

pub struct AppState {
    scanning: AtomicBool,
    job_running: AtomicBool,
    control: ControlFlags,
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
}

impl LargeScanGuard<'_> {
    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel)
    }
}

impl AppState {
    pub fn new() -> Self {
        Self::new_with_control(ControlFlags::default())
    }

    /// Creates state with externally owned cancellation flags (used by the elevated helper so
    /// control messages arriving over the pipe can reach the running scan or clean job).
    pub fn new_with_control(control: ControlFlags) -> Self {
        Self {
            scanning: AtomicBool::new(false),
            job_running: AtomicBool::new(false),
            control,
        }
    }

    /// Cloneable handles to the cancellation flags.
    pub fn control(&self) -> ControlFlags {
        self.control.clone()
    }

    pub fn cancel_scan(&self) {
        self.control.cancel_scan();
    }

    pub fn cancel_job(&self) {
        self.control.cancel_job();
    }

    pub fn scan_cancelled(&self) -> bool {
        self.control.scan_cancelled()
    }

    pub fn job_cancelled(&self) -> bool {
        self.control.job_cancelled()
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
        self.control.reset_scan();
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
        self.control.reset_job();
        Ok(BusyGuard {
            flag: &self.job_running,
        })
    }

    /// Acquires the scan slot for a large-file scan and registers its cancel flag.
    pub fn begin_large_scan(&self) -> Result<LargeScanGuard<'_>, AppError> {
        let busy = self.begin_scan()?;
        Ok(LargeScanGuard {
            _busy: busy,
            cancel: self.control.scan_flag(),
        })
    }

    /// Asks the running large-file scan (or category scan) to stop; returns true when a scan was
    /// running.
    pub fn cancel_large_scan(&self) -> bool {
        if !self.scanning.load(Ordering::SeqCst) {
            return false;
        }
        self.control.cancel_scan();
        true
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

    #[test]
    fn control_flags_reset_on_new_scan_and_job_and_can_be_shared() {
        let state = AppState::new();
        state.cancel_scan();
        assert!(state.scan_cancelled());
        let scan = state.begin_scan().expect("scan");
        assert!(!state.scan_cancelled());
        state.cancel_scan();
        assert!(state.scan_cancelled());
        drop(scan);

        state.cancel_job();
        let job = state.begin_job().expect("job");
        assert!(!state.job_cancelled());
        let shared = state.control();
        shared.cancel_job();
        assert!(state.job_cancelled());
        drop(job);

        // A helper receives its own shared flags and observes the same state.
        let helper = AppState::new_with_control(ControlFlags::default());
        let flags = helper.control();
        flags.cancel_all();
        assert!(helper.scan_cancelled());
        assert!(helper.job_cancelled());
    }
}
