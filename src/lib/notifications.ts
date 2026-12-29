// Best-effort Windows notifications from the WebView process (e.g. Rinse app update notice and
// auto-clean confirmations). Junk notifications are sent by Rust (`notify_junk`), which owns the
// dedup state.

import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

export type NotificationKind = "junk" | "auto_clean" | "updater";

export async function notify(
  title: string,
  body: string,
  kind: NotificationKind = "junk",
): Promise<void> {
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      granted = (await requestPermission()) === "granted";
    }
    if (granted) {
      sendNotification({ title, body, extra: { kind } });
    }
  } catch {
    // Notifications are optional: a failure must never break a scan.
  }
}
