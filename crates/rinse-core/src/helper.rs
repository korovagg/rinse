//! Line-delimited JSON protocol between the non-elevated UI process and the elevated helper
//! process (`rinse.exe --helper --pipe <name>`).
//!
//! The UI owns the job slot and sends one [`HelperRequest`]; the helper streams
//! [`HelperMessage`] lines back and finishes with a terminal message (`scan_finished`,
//! `clean_finished`, `startup_toggled` or `error`). The helper only accepts category ids and
//! startup entry identifiers — never filesystem paths to delete.

use serde::{Deserialize, Serialize};

use crate::errors::AppError;
use crate::model::{CategoryScan, CleanProgress, CleanSummary, ScanProgress, StartupSource};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "method", rename_all = "snake_case")]
pub enum HelperRequest {
    ScanSystem {
        #[serde(default)]
        exclusions: Vec<String>,
        /// True when cancellation was already requested before the helper connected (for example
        /// while the UAC prompt was open). The helper starts with its cancel flags already set.
        #[serde(default)]
        cancelled: bool,
    },
    CleanSystem {
        ids: Vec<String>,
        #[serde(default)]
        exclusions: Vec<String>,
        /// See [`HelperRequest::ScanSystem`].
        #[serde(default)]
        cancelled: bool,
    },
    SetStartupEnabled {
        source: StartupSource,
        name: String,
        enabled: bool,
    },
}

impl HelperRequest {
    /// Marks a scan/clean request as already cancelled; startup requests are unaffected.
    pub fn mark_cancelled(&mut self) {
        match self {
            HelperRequest::ScanSystem { cancelled, .. }
            | HelperRequest::CleanSystem { cancelled, .. } => *cancelled = true,
            HelperRequest::SetStartupEnabled { .. } => {}
        }
    }

    pub fn is_cancelled(&self) -> bool {
        match self {
            HelperRequest::ScanSystem { cancelled, .. }
            | HelperRequest::CleanSystem { cancelled, .. } => *cancelled,
            HelperRequest::SetStartupEnabled { .. } => false,
        }
    }
}

/// Out-of-band control message sent by the UI over the helper pipe while a scan or clean job is
/// running. Cancellation stops at the next safe point (between categories or files); a special
/// operation already in progress completes normally.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HelperControl {
    Cancel,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HelperMessage {
    ScanProgress {
        progress: ScanProgress,
    },
    ScanFinished {
        categories: Vec<CategoryScan>,
        #[serde(default)]
        cancelled: bool,
    },
    CleanProgress {
        progress: CleanProgress,
    },
    CleanFinished {
        summary: CleanSummary,
    },
    StartupToggled,
    Log {
        line: String,
    },
    Error {
        error: AppError,
    },
}

impl HelperMessage {
    /// Terminal messages complete the request; the caller stops reading afterwards.
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            HelperMessage::ScanFinished { .. }
                | HelperMessage::CleanFinished { .. }
                | HelperMessage::StartupToggled
                | HelperMessage::Error { .. }
        )
    }
}

/// Serializes a protocol value into one JSON line (without the trailing newline).
pub fn encode_line<T: Serialize>(value: &T) -> Option<String> {
    serde_json::to_string(value).ok()
}

pub fn parse_request(line: &str) -> Option<HelperRequest> {
    serde_json::from_str(line).ok()
}

pub fn parse_message(line: &str) -> Option<HelperMessage> {
    serde_json::from_str(line).ok()
}

pub fn parse_control(line: &str) -> Option<HelperControl> {
    serde_json::from_str(line).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::ErrorCode;
    use crate::model::CategoryGroup;

    #[test]
    fn requests_round_trip() {
        let request = HelperRequest::CleanSystem {
            ids: vec!["windows_temp".into()],
            exclusions: vec![r"C:\Keep".into()],
            cancelled: false,
        };
        let line = encode_line(&request).unwrap();
        assert!(!line.contains('\n'));
        match parse_request(&line).unwrap() {
            HelperRequest::CleanSystem {
                ids,
                exclusions,
                cancelled,
            } => {
                assert_eq!(ids, vec!["windows_temp"]);
                assert_eq!(exclusions, vec![r"C:\Keep"]);
                assert!(!cancelled);
            }
            other => panic!("unexpected request: {other:?}"),
        }
        assert!(matches!(
            parse_request(
                &encode_line(&HelperRequest::ScanSystem {
                    exclusions: vec![],
                    cancelled: false
                })
                .unwrap()
            ),
            Some(HelperRequest::ScanSystem {
                cancelled: false,
                ..
            })
        ));
        assert!(parse_request("not json").is_none());
    }

    #[test]
    fn cancelled_requests_round_trip_and_older_requests_still_parse() {
        let mut scan = HelperRequest::ScanSystem {
            exclusions: vec![],
            cancelled: false,
        };
        assert!(!scan.is_cancelled());
        scan.mark_cancelled();
        assert!(scan.is_cancelled());
        let parsed = parse_request(&encode_line(&scan).unwrap()).unwrap();
        assert!(parsed.is_cancelled());
        assert!(matches!(
            parsed,
            HelperRequest::ScanSystem {
                cancelled: true,
                ..
            }
        ));
        // Requests from an older UI without the field default to not cancelled.
        assert!(!parse_request(r#"{"method":"scan_system"}"#)
            .unwrap()
            .is_cancelled());

        let mut clean = HelperRequest::CleanSystem {
            ids: vec!["windows_temp".into()],
            exclusions: vec![],
            cancelled: false,
        };
        clean.mark_cancelled();
        assert!(clean.is_cancelled());
        let parsed = parse_request(&encode_line(&clean).unwrap()).unwrap();
        assert!(matches!(
            parsed,
            HelperRequest::CleanSystem {
                cancelled: true,
                ..
            }
        ));

        let mut startup = HelperRequest::SetStartupEnabled {
            source: StartupSource::HklmRun,
            name: "Updater".into(),
            enabled: true,
        };
        startup.mark_cancelled();
        assert!(!startup.is_cancelled());
    }

    #[test]
    fn startup_request_round_trips() {
        let request = HelperRequest::SetStartupEnabled {
            source: StartupSource::HklmRun,
            name: "Updater".into(),
            enabled: false,
        };
        let parsed = parse_request(&encode_line(&request).unwrap()).unwrap();
        assert!(matches!(
            parsed,
            HelperRequest::SetStartupEnabled {
                source: StartupSource::HklmRun,
                enabled: false,
                ..
            }
        ));
    }

    #[test]
    fn controls_round_trip() {
        let line = encode_line(&HelperControl::Cancel).unwrap();
        assert_eq!(line, "\"cancel\"");
        assert_eq!(parse_control(&line), Some(HelperControl::Cancel));
        assert!(parse_control("not json").is_none());
        assert!(parse_control(r#"{"method":"clean_system"}"#).is_none());
    }

    #[test]
    fn messages_round_trip_and_mark_terminal() {
        let message = HelperMessage::ScanFinished {
            categories: vec![CategoryScan {
                id: "windows_temp".into(),
                group: CategoryGroup::System,
                requires_admin: true,
                default_checked: true,
                auto_clean: false,
                bytes: 10,
                files: 1,
                error: None,
            }],
            cancelled: false,
        };
        assert!(message.is_terminal());
        assert!(matches!(
            parse_message(&encode_line(&message).unwrap()),
            Some(HelperMessage::ScanFinished { categories, cancelled: false })
                if categories[0].id == "windows_temp"
        ));
        let cancelled = HelperMessage::ScanFinished {
            categories: vec![],
            cancelled: true,
        };
        assert!(matches!(
            parse_message(&encode_line(&cancelled).unwrap()),
            Some(HelperMessage::ScanFinished {
                cancelled: true,
                ..
            })
        ));
        // Older helper messages without the new field still parse.
        assert!(matches!(
            parse_message(r#"{"type":"scan_finished","categories":[]}"#),
            Some(HelperMessage::ScanFinished {
                cancelled: false,
                ..
            })
        ));

        let progress = HelperMessage::CleanProgress {
            progress: CleanProgress {
                id: "windows_temp".into(),
                phase: crate::model::CleanPhase::Cleaning,
                freed_bytes: None,
                deleted_files: None,
                skipped_files: None,
                error: None,
            },
        };
        assert!(!progress.is_terminal());
        assert!(parse_message(&encode_line(&progress).unwrap()).is_some());

        let log = HelperMessage::Log {
            line: "hello".into(),
        };
        assert!(!log.is_terminal());

        let error = HelperMessage::Error {
            error: AppError::new(ErrorCode::ElevationCancelled),
        };
        assert!(error.is_terminal());
        assert!(matches!(
            parse_message(&encode_line(&error).unwrap()),
            Some(HelperMessage::Error { error }) if error.code == ErrorCode::ElevationCancelled
        ));
        assert!(HelperMessage::StartupToggled.is_terminal());
        assert!(HelperMessage::ScanFinished {
            categories: vec![],
            cancelled: false
        }
        .is_terminal());
        assert!(HelperMessage::CleanFinished {
            summary: CleanSummary {
                results: vec![],
                freed_bytes: 0,
                cancelled: false,
            }
        }
        .is_terminal());
    }
}
