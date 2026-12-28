//! Structured errors. Rust never returns user-facing prose to the UI: it returns a stable
//! [`ErrorCode`] (plus optional interpolation params and raw third-party details), and the
//! frontend translates it via `errors.<code>`. Log messages use the English `Display` impl.

use std::collections::BTreeMap;
use std::fmt;

use serde::{Deserialize, Serialize};

/// Stable error identifiers. Every variant must have an `errors.<snake_case>` entry in every
/// locale — `scripts/check-i18n.mjs` enforces this against `src/locales/*.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Internal,
    InvalidRequest,
    JobAlreadyRunning,
    ElevationCancelled,
    HelperUnavailable,
    IoFailed,
    ScanFailed,
    CleanFailed,
    RecycleBinFailed,
    HibernationFailed,
    RestorePointsFailed,
    WindowsOldFailed,
    LargeScanFailed,
    LargeScanCancelled,
    DeleteToRecycleBinFailed,
    PathNotAllowed,
    StartupWriteFailed,
    StartupEntryNotFound,
    AutostartFailed,
    OpenUrlBlocked,
}

/// An error that can cross the IPC boundary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppError {
    pub code: ErrorCode,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub params: BTreeMap<String, String>,
    /// Raw technical detail (tool output, path, HRESULT). Shown verbatim and never translated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl AppError {
    pub fn new(code: ErrorCode) -> Self {
        Self {
            code,
            params: BTreeMap::new(),
            detail: None,
        }
    }

    pub fn with_detail(code: ErrorCode, detail: impl Into<String>) -> Self {
        let detail = detail.into();
        Self {
            code,
            params: BTreeMap::new(),
            detail: if detail.trim().is_empty() {
                None
            } else {
                Some(detail)
            },
        }
    }

    #[allow(dead_code)]
    pub fn param(mut self, key: &str, value: impl Into<String>) -> Self {
        self.params.insert(key.to_string(), value.into());
        self
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}", self.code)?;
        if !self.params.is_empty() {
            write!(f, " {:?}", self.params)?;
        }
        if let Some(detail) = &self.detail {
            write!(f, ": {detail}")?;
        }
        Ok(())
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::with_detail(ErrorCode::IoFailed, err.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_to_code_and_detail_only() {
        let err = AppError::with_detail(ErrorCode::IoFailed, "disk full");
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "io_failed");
        assert_eq!(json["detail"], "disk full");
        assert!(json.get("params").is_none());
    }

    #[test]
    fn blank_detail_is_dropped() {
        let err = AppError::with_detail(ErrorCode::Internal, "   ");
        assert!(err.detail.is_none());
    }
}
