//! Recycle Bin helpers: measuring and emptying the current user's Recycle Bin, and moving files
//! to the Recycle Bin.
//!
//! Moving uses `ITransferSource::RecycleItem`, which only recycles: when an item cannot be
//! recycled (the bin is disabled on the drive, the item is larger than the bin allows, the path
//! is too long) the call fails and the file stays where it was. `IFileOperation::DeleteItem` is
//! deliberately not used: with silent flags it deletes such items permanently instead.

use std::path::Path;

use crate::delete::CleanOutcome;
use crate::errors::AppResult;

/// Current size and item count of the current user's Recycle Bin (all drives).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RecycleBinInfo {
    pub bytes: u64,
    pub items: u64,
}

#[cfg(windows)]
mod imp {
    use std::cell::OnceCell;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::{
        BHID_Transfer, FOLDERID_RecycleBinFolder, IShellItem, ITransferSource,
        SHCreateItemFromParsingName, SHEmptyRecycleBinW, SHGetKnownFolderItem, SHQueryRecycleBinW,
        KF_FLAG_DEFAULT, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND, SHQUERYRBINFO,
        TSF_NORMAL,
    };

    use super::RecycleBinInfo;
    use crate::errors::{AppError, AppResult, ErrorCode};

    struct ComInit {
        initialized: bool,
    }

    impl ComInit {
        fn new() -> AppResult<Self> {
            // RPC_E_CHANGED_MODE: the thread already has a COM apartment; use it as is.
            const RPC_E_CHANGED_MODE: i32 = 0x8001_0106u32 as i32;
            let hr =
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
            if hr.is_ok() {
                return Ok(Self { initialized: true });
            }
            if hr.0 == RPC_E_CHANGED_MODE {
                return Ok(Self { initialized: false });
            }
            Err(AppError::with_detail(
                ErrorCode::IoFailed,
                format!("CoInitializeEx failed: {hr:?}"),
            ))
        }
    }

    impl Drop for ComInit {
        fn drop(&mut self) {
            if self.initialized {
                unsafe { CoUninitialize() };
            }
        }
    }

    thread_local! {
        static COM: OnceCell<()> = const { OnceCell::new() };
    }

    /// Initializes COM once per thread and keeps it initialized for the thread's lifetime, so
    /// every shell call (and each balance of CoInitializeEx) stays paired on the same thread.
    fn ensure_com() -> AppResult<()> {
        COM.with(|cell| {
            if cell.get().is_none() {
                // Leak the guard on purpose: COM stays initialized until the thread exits.
                let guard = ComInit::new()?;
                std::mem::forget(guard);
                let _ = cell.set(());
            }
            Ok(())
        })
    }

    pub fn query() -> AppResult<RecycleBinInfo> {
        let mut info = SHQUERYRBINFO {
            cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
            i64Size: 0,
            i64NumItems: 0,
        };
        let hr = unsafe { SHQueryRecycleBinW(PCWSTR::null(), &mut info) };
        if hr.is_err() {
            return Err(AppError::with_detail(
                ErrorCode::RecycleBinFailed,
                format!("SHQueryRecycleBinW failed: {hr:?}"),
            ));
        }
        Ok(RecycleBinInfo {
            bytes: u64::try_from(info.i64Size).unwrap_or(0),
            items: u64::try_from(info.i64NumItems).unwrap_or(0),
        })
    }

    pub fn empty() -> AppResult<RecycleBinInfo> {
        let before = query()?;
        let flags = SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND;
        // S_FALSE (the bin was already empty) is a success HRESULT, so it arrives as Ok here.
        if let Err(err) = unsafe { SHEmptyRecycleBinW(None, PCWSTR::null(), flags) } {
            return Err(AppError::with_detail(
                ErrorCode::RecycleBinFailed,
                format!("SHEmptyRecycleBinW failed: {err}"),
            ));
        }
        let after = query()?;
        Ok(RecycleBinInfo {
            bytes: before.bytes.saturating_sub(after.bytes),
            items: before.items.saturating_sub(after.items),
        })
    }

    /// Human-readable reason for common shell copy-engine failures (FACILITY_SHELL).
    fn shell_reason(code: i32) -> Option<&'static str> {
        let raw = code as u32;
        if (raw >> 16) & 0x1FFF != 0x27 {
            return None;
        }
        Some(match raw {
            0x8027_0002 | 0x8027_0003 => "the operation was cancelled",
            0x8027_0004 => "the operation requires elevation",
            0x8027_0005 => "invalid source path",
            0x8027_0006 => "invalid destination path",
            0x8027_000A => "access denied to the source",
            0x8027_000C => "the source does not exist or is unavailable",
            0x8027_0012 => "the source is in use by another process",
            0x8027_001C => "the destination is full",
            0x8027_0029 => "the Recycle Bin is not available on this drive",
            0x8027_002A => "the item is too large for the Recycle Bin",
            0x8027_002B => "the item is too deep for the Recycle Bin",
            0x8027_002C => "the Recycle Bin could not be found or is unavailable",
            0x8027_0039 => "the item is read-only",
            0x8027_003B => "blocked by policy",
            _ => "the shell's file operation failed",
        })
    }

    fn detail(path: &Path, err: windows::core::Error) -> String {
        let code = err.code().0;
        match shell_reason(code) {
            Some(reason) => format!("{}: {reason} ({:#010x})", path.display(), code as u32),
            None => format!("{}: {err}", path.display()),
        }
    }

    pub fn move_to_recycle_bin(path: &Path) -> AppResult<()> {
        ensure_com()?;
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let failed = |err: windows::core::Error| {
            AppError::with_detail(ErrorCode::DeleteToRecycleBinFailed, detail(path, err))
        };
        let item: IShellItem =
            unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None) }.map_err(failed)?;
        let recycle_bin: IShellItem =
            unsafe { SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None) }
                .map_err(failed)?;
        let folder = unsafe { item.GetParent() }.map_err(failed)?;
        let source: ITransferSource =
            unsafe { folder.BindToHandler(None, &BHID_Transfer) }.map_err(failed)?;
        unsafe { source.RecycleItem(&item, &recycle_bin, TSF_NORMAL.0 as u32) }.map_err(failed)?;
        Ok(())
    }
}

/// Measures the current user's Recycle Bin.
pub fn query() -> AppResult<RecycleBinInfo> {
    #[cfg(windows)]
    {
        imp::query()
    }
    #[cfg(not(windows))]
    {
        Err(crate::errors::AppError::new(
            crate::errors::ErrorCode::RecycleBinFailed,
        ))
    }
}

/// Empties the current user's Recycle Bin without confirmation or sound. Returns the space and
/// items that were removed. Other users' Recycle Bins are not touched.
pub fn empty() -> AppResult<CleanOutcome> {
    #[cfg(windows)]
    {
        let freed = imp::empty()?;
        Ok(CleanOutcome {
            freed_bytes: freed.bytes,
            deleted_files: freed.items,
            skipped_files: 0,
            cancelled: false,
        })
    }
    #[cfg(not(windows))]
    {
        Err(crate::errors::AppError::new(
            crate::errors::ErrorCode::RecycleBinFailed,
        ))
    }
}

/// Moves one file to the Recycle Bin. Never falls back to permanent deletion.
pub fn move_to_recycle_bin(path: &Path) -> AppResult<()> {
    #[cfg(windows)]
    {
        imp::move_to_recycle_bin(path)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err(crate::errors::AppError::new(
            crate::errors::ErrorCode::DeleteToRecycleBinFailed,
        ))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::errors::ErrorCode;

    #[test]
    #[ignore = "moves files into the real Recycle Bin on the host machine"]
    fn live_recycle_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rinse-live-recycle-test.txt");
        std::fs::write(&path, b"hello").unwrap();
        move_to_recycle_bin(&path).expect("move to Recycle Bin");
        assert!(!path.exists());
    }

    #[test]
    fn missing_file_is_reported_not_deleted() {
        let err =
            move_to_recycle_bin(Path::new(r"C:\RinseDoesNotExist\missing-file.bin")).unwrap_err();
        assert_eq!(err.code, ErrorCode::DeleteToRecycleBinFailed);
    }
}
