//! Data shared between the core, the Tauri commands and the UI. Payload structs serialize as
//! camelCase for the frontend; the helper protocol wraps them in tagged enums (see `helper`).

use serde::{Deserialize, Serialize};

use crate::errors::AppError;

/// Where a cleanup category belongs in the UI and whether it needs administrator rights.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CategoryGroup {
    /// User-level junk that can be scanned and cleaned without elevation.
    User,
    /// Windows-level junk; only the elevated helper may scan or clean it.
    System,
    /// Optional Windows-level operations that are off by default (Prefetch, Windows.old,
    /// hibernation, old restore points).
    Advanced,
}

impl CategoryGroup {
    /// Groups that require the elevated helper.
    pub fn requires_admin(self) -> bool {
        !matches!(self, CategoryGroup::User)
    }
}

/// Result of measuring one cleanup category.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryScan {
    pub id: String,
    pub group: CategoryGroup,
    pub requires_admin: bool,
    pub default_checked: bool,
    pub auto_clean: bool,
    pub bytes: u64,
    pub files: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

/// Result of measuring user-level or system categories. When the user cancelled the scan,
/// `categories` holds the categories measured before the cancellation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOutcome {
    pub categories: Vec<CategoryScan>,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CleanStatus {
    Done,
    Partial,
    Failed,
    Skipped,
    Cancelled,
}

/// Outcome of cleaning one category.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryCleanResult {
    pub id: String,
    pub status: CleanStatus,
    pub freed_bytes: u64,
    pub deleted_files: u64,
    pub skipped_files: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanSummary {
    pub results: Vec<CategoryCleanResult>,
    pub freed_bytes: u64,
    #[serde(default)]
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanState {
    Started,
    Finished,
    Failed,
}

/// Emitted while user-level or system-level categories are measured.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub category: String,
    pub state: ScanState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CleanPhase {
    Queued,
    Cleaning,
    Done,
    Failed,
    Skipped,
    Cancelled,
}

/// Emitted per category while a clean job runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanProgress {
    pub id: String,
    pub phase: CleanPhase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freed_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_files: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped_files: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryKind {
    Clean,
    AutoClean,
    LargeFiles,
}

/// Bytes reclaimed by one category in a history record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCategory {
    pub id: String,
    pub freed_bytes: u64,
    pub deleted_files: u64,
}

/// One line of `history.json` (newest first).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub timestamp: String,
    pub kind: HistoryKind,
    pub bytes: u64,
    #[serde(default)]
    pub categories: Vec<HistoryCategory>,
    /// Number of files moved to the Recycle Bin (large files runs only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<u64>,
    /// True when the run was cancelled part-way through; the recorded bytes are still accurate.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeFile {
    pub path: String,
    pub size_bytes: u64,
    /// Last modification time in RFC 3339 (UTC), when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeScanResult {
    pub files: Vec<LargeFile>,
    pub total_found: u64,
    pub total_bytes: u64,
    pub scanned_files: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeScanProgress {
    pub scanned_files: u64,
    pub found: u64,
    pub current_dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeDeleteFailure {
    pub path: String,
    pub error: AppError,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeDeleteSummary {
    pub moved: Vec<LargeFile>,
    pub failed: Vec<LargeDeleteFailure>,
    pub moved_bytes: u64,
}

/// Where a startup entry lives. Machine-wide sources can only be changed by the elevated helper.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StartupSource {
    HkcuRun,
    HklmRun,
    HkcuRun32,
    HklmRun32,
    UserStartupFolder,
    MachineStartupFolder,
}

impl StartupSource {
    pub fn is_machine(self) -> bool {
        matches!(
            self,
            StartupSource::HklmRun | StartupSource::HklmRun32 | StartupSource::MachineStartupFolder
        )
    }

    pub fn is_folder(self) -> bool {
        matches!(
            self,
            StartupSource::UserStartupFolder | StartupSource::MachineStartupFolder
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupEntry {
    pub source: StartupSource,
    /// Registry value name or the file name inside the Startup folder.
    pub name: String,
    /// Registry command line or the full path of the Startup folder file.
    pub command: String,
    pub enabled: bool,
    /// Executable parsed from `command`, for display only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub executable: Option<String>,
}
