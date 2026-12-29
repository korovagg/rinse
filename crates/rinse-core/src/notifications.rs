//! Deduplication state for “junk found” notifications.
//!
//! Background checks run every few hours, so notifying on every scan would spam the user. The
//! rule is: notify when junk appears, when the amount changed noticeably (at least 10 %) or when
//! the same amount is still pending after 24 hours. After a clean or when no junk is left the
//! state is cleared so the next amount is announced as new.

use std::path::Path;

use serde::{Deserialize, Serialize};

pub const NOTIFICATION_STATE_FILE: &str = "notifications.json";
/// Re-notify about an unchanged amount of junk after 24 hours.
pub const RENOTIFY_INTERVAL_SECS: u64 = 24 * 60 * 60;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationState {
    /// Amount of junk in bytes that was last announced.
    pub junk_bytes: u64,
    /// Unix timestamp (seconds) of the last notification.
    pub last_notified_at: Option<u64>,
}

/// True when an amount changed enough to be worth a new notification (>= 10 % of the larger
/// value). A new amount appearing after zero is always significant.
pub fn is_significant_change(previous: u64, current: u64) -> bool {
    if current == 0 {
        return false;
    }
    if previous == 0 {
        return true;
    }
    if previous == current {
        return false;
    }
    let difference = previous.abs_diff(current);
    difference.saturating_mul(10) >= previous.max(current)
}

/// True when a notification should be shown for `bytes` at time `now`.
pub fn should_notify(state: &NotificationState, bytes: u64, now: u64) -> bool {
    if bytes == 0 {
        return false;
    }
    if state.junk_bytes == 0 || is_significant_change(state.junk_bytes, bytes) {
        return true;
    }
    match state.last_notified_at {
        Some(last) => now.saturating_sub(last) >= RENOTIFY_INTERVAL_SECS,
        None => true,
    }
}

/// Records that `bytes` were just notified at time `now`.
pub fn record_notification(state: &mut NotificationState, bytes: u64, now: u64) {
    state.junk_bytes = bytes;
    state.last_notified_at = Some(now);
}

/// Clears the pending markers when there is nothing to notify about anymore.
pub fn clear_notified(state: &mut NotificationState) {
    state.junk_bytes = 0;
    state.last_notified_at = None;
}

/// Loads the notification state from `root/notifications.json` (missing/invalid = empty).
pub fn load_state(root: &Path) -> NotificationState {
    std::fs::read_to_string(root.join(NOTIFICATION_STATE_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Persists the notification state; failures are logged and otherwise ignored.
pub fn save_state(root: &Path, state: &NotificationState) {
    if let Err(err) = crate::settings::write_json_atomic(&root.join(NOTIFICATION_STATE_FILE), state)
    {
        tracing::warn!("cannot save notification state: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notifies_when_junk_appears_and_not_for_the_same_amount() {
        let state = NotificationState::default();
        assert!(!should_notify(&state, 0, 100));
        assert!(should_notify(&state, 2048, 100));

        let mut state = state;
        record_notification(&mut state, 2048, 1_000);
        // Same amount soon after: no notification.
        assert!(!should_notify(&state, 2048, 1_000 + 3 * 3600));
        // Slightly changed amount: not significant enough.
        assert!(!should_notify(&state, 2100, 1_000 + 3 * 3600));
    }

    #[test]
    fn notifies_on_a_significant_change() {
        assert!(is_significant_change(1000, 1200));
        assert!(is_significant_change(1000, 800));
        assert!(!is_significant_change(1000, 1050));
        assert!(!is_significant_change(1000, 1000));
        assert!(is_significant_change(0, 10));
        assert!(!is_significant_change(0, 0));

        let mut state = NotificationState::default();
        record_notification(&mut state, 10_000, 1_000);
        assert!(should_notify(&state, 20_000, 1_000 + 60));
        assert!(should_notify(&state, 5_000, 1_000 + 60));
        assert!(!should_notify(&state, 10_500, 1_000 + 60));
    }

    #[test]
    fn reminds_once_per_day_and_clears_when_empty() {
        let mut state = NotificationState::default();
        record_notification(&mut state, 4096, 1_000);
        assert!(!should_notify(
            &state,
            4096,
            1_000 + RENOTIFY_INTERVAL_SECS - 1
        ));
        assert!(should_notify(&state, 4096, 1_000 + RENOTIFY_INTERVAL_SECS));

        // Zero bytes clears the pending markers.
        assert!(!should_notify(&state, 0, 1_000 + RENOTIFY_INTERVAL_SECS));
        clear_notified(&mut state);
        assert_eq!(state, NotificationState::default());
        assert!(should_notify(&state, 4096, 2_000));
    }

    #[test]
    fn state_round_trips_on_disk() {
        let root = std::env::temp_dir().join(format!(
            "rinse-notifications-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = NotificationState {
            junk_bytes: 4096,
            last_notified_at: Some(42),
        };
        save_state(&root, &state);
        assert_eq!(load_state(&root), state);
        let _ = std::fs::remove_dir_all(&root);
    }
}
