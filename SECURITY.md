# Security Policy

Rinse deletes files and changes startup entries on your PC, so security reports are taken seriously.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's private vulnerability reporting:

1. Open the [Security tab](https://github.com/korovagg/rinse/security) of this repository.
2. Click **Report a vulnerability** and describe the problem, the affected version and steps to reproduce (a proof of concept is welcome).

You can expect an initial response within a few days. Once the issue is confirmed and fixed, a new release is published and the advisory is disclosed with credit (unless you prefer to stay anonymous).

## Scope

In scope:

- deleting files outside a category's allowed roots (for example through crafted exclusions, junctions/reparse points, path traversal, or a helper request the UI process would never send);
- bypassing the elevated helper checks (pipe ownership, allowed category ids, existing startup entries only) or gaining privileges through Rinse;
- moving files outside the validated rules in the largest-files tool, or permanently deleting them there instead of recycling;
- integrity of the self-update flow (update signature verification, update endpoint handling) or bypassing the `open_url` host allowlist.

Out of scope:

- the fact that cleaning junk categories deletes the selected files permanently — that is the documented behaviour, gated by the confirmation dialog;
- issues that require an attacker to already have administrator rights or write access to the Rinse installation folder (`C:\Program Files\Rinse`, where logs and history are stored);
- files that are skipped because another process holds them open;
- SmartScreen warnings: the installers are not Authenticode-signed yet (see the README);
- missing hardening headers on GitHub-hosted pages.

## Supported versions

| Version | Supported |
|---|---|
| latest release | yes |
| older releases | no — update to the latest release |

## How Rinse reduces risk

- The UI runs without administrator rights (`asInvoker`). Privileged actions (measuring/cleaning system and advanced categories, switching all-users startup entries) are executed by a short-lived elevated helper started through UAC over a random named pipe.
- The helper verifies that the pipe belongs to the Rinse executable, accepts only category ids from the system/advanced groups and startup entry identifiers — never filesystem paths to delete — plus a `cancel` control message on the same pipe, resolves category targets itself, validates exclusions (absolute folder paths, no wildcards), and only changes startup entries that already exist.
- Category cleaning only deletes the contents of the category's own target directories; reparse points are never followed or deleted; user exclusions are respected while measuring and while cleaning.
- The largest-files tool only moves regular files to the Recycle Bin via `ITransferSource::RecycleItem` (no permanent fallback). Before each move the path is re-validated: reparse points anywhere in the path (including parent folders) are rejected, 8.3 short names and other aliases are resolved to the real canonical path, that real path is compared with the real protected locations and excluded folders, and only the verified canonical path is recycled.
- Scheduled auto-clean runs in the non-elevated process and only touches the selected safe user-level categories.
- Self-updates are verified by the Tauri updater with the minisign public key embedded in the app.
- No telemetry; network endpoints are listed in the README.
