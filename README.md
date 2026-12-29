<div align="center">
  <img src="src-tauri/icons/128x128.png" alt="Rinse" width="96" height="96">
  <h1>Rinse</h1>
  <p><strong>A lightweight Windows cleanup utility.</strong></p>
  <p>
    <a href="https://github.com/korovagg/rinse/releases/latest"><img src="https://img.shields.io/github/v/release/korovagg/rinse?style=flat-square&label=release" alt="Latest release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/korovagg/rinse?style=flat-square" alt="License: MIT"></a>
    <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=flat-square" alt="Windows 10 and 11">
    <img src="https://img.shields.io/badge/Rust%20%C2%B7%20Tauri%202-000000?style=flat-square&logo=tauri&logoColor=FFC131" alt="Rust and Tauri 2">
    <img src="https://img.shields.io/badge/telemetry-none-16a34a?style=flat-square" alt="No telemetry">
  </p>
</div>

**Rinse** frees disk space on Windows: it measures and cleans temporary files, browser and application caches, Windows Update leftovers, error reports, memory dumps and other junk, finds large files on fixed drives, and switches startup entries off and on without deleting them.

![Rinse main window](docs/assets/rinse.png)

## Features

- **Small native app** — Rust + Tauri 2, uses the WebView2 runtime that ships with Windows.
- **Clean tab** — every category shows its size and file count. Safe categories are selected by default; advanced operations (Prefetch, Windows.old, the hibernation file, old restore points) are off by default and explain their consequences in the confirmation dialog. Locked or in-use files are skipped and counted in the report.
- **Least privilege** — the UI runs without administrator rights. User-level categories are scanned and cleaned directly; system and advanced categories are measured and cleaned by the same executable started as an elevated helper over UAC (one prompt per check or clean).
- **Exclusions** — folders you add in Settings are never scanned, measured or cleaned.
- **Largest files** - searches all fixed drives for files at or above a chosen size (50 MB, 100 MB, 500 MB or 1 GB), shows the 500 largest and moves the selected ones to the Recycle Bin. A parallel directory walk reads names, sizes and dates straight from the directory listing without opening files, so drives are searched quickly and no administrator rights are needed. Windows, Program Files, ProgramData, system files and excluded folders are never offered.
- **Startup** — lists registry `Run` entries and both Startup folders with their enabled state. Switches write the same `StartupApproved` value Task Manager writes; entries are never deleted. User entries change directly, machine-wide entries go through the elevated helper.
- **Background work** - closing the window to the tray destroys the WebView2 window and releases its memory; Rinse keeps running as a small native process for tray actions, background checks every 1/3/6/12/24 hours, notifications and scheduled auto-clean (off by default, only the safe user-level categories you pick - never system or advanced, and the Recycle Bin is off by default there). Junk notifications are deduplicated: Rinse notifies when junk appears or changes noticeably and at most once per 24 hours for the same amount. Clicking a notification opens the window (a Rinse update notification opens “What's new”). Opening the window recreates it instantly with the last cached scan.
- **Cancel safely** - category scans, elevated system scans and cleans can be cancelled from the header or progress area. Cancellation stops at safe points between categories or files, the current file operation completes, partial results stay visible and unfinished categories are marked as cancelled; special operations (Recycle Bin, hibernation, restore points, Windows.old) are never interrupted once started.
- **History, logs and diagnostics** — every clean run is recorded locally (`history.json`, last 200 runs); cancelled runs record the bytes that were actually freed and are marked as cancelled. The log drawer shows the current session and copies diagnostics for a bug report.
- **Settings** — theme (System / Light / Dark), language (Auto / English / Русский / Deutsch / Français / Español / Polski), startup scan, background checks and interval, scheduled auto-clean, autostart/start minimized, automatic Rinse update checks, excluded folders. All settings live in `settings.json` owned by Rust, can be copied and imported as JSON, and are applied immediately to the tray, background checks, timer and language.
- **Tray** - closing the window closes it to the notification area; the tray menu opens the window, starts a scan or quits.
- **Privacy** — no telemetry, analytics, crash reporting or accounts.

## Download

| Source | How to install |
|---|---|
| **GitHub Releases** (recommended) | Download `Rinse_<version>_x64-setup.exe` from the [latest release](https://github.com/korovagg/rinse/releases/latest) and run it. |
| **winget** | `winget install Korowin.Rinse` — the package manifest is in review at [microsoft/winget-pkgs#520020](https://github.com/microsoft/winget-pkgs/pull/520020). |

The installer is per-machine: Rinse is installed to `C:\Program Files\Rinse` for all users, so the installer asks for administrator rights (UAC). The app itself runs as a normal user.

> **SmartScreen:** the installers are not Authenticode-signed yet, so Windows SmartScreen may show “Windows protected your PC” when you run one. Choose **More info → Run anyway**.

### Requirements

- Windows 10 (1809 or newer) or Windows 11, 64-bit (x64).
- WebView2 runtime (already present on Windows 11 and up-to-date Windows 10; the installer downloads it if missing).

## How it works

| Tab | What it does | Elevation |
|---|---|---|
| Clean | Measures and deletes the contents of the directories listed in [docs/categories.md](docs/categories.md). User-level categories run in the UI process; system and advanced categories run in the elevated helper. | Only for system and advanced categories |
| Largest files | Walks all fixed drives, skips reparse points, hidden+system entries, system locations and exclusions, keeps the 500 largest files at or above the threshold. Deletion re-validates every path and uses `ITransferSource::RecycleItem`, which only recycles: when a file cannot be recycled it stays where it is and the error is reported — nothing is ever deleted permanently here. | No |
| Startup | Reads `HKCU`/`HKLM` `Run` keys (64- and 32-bit views) and both Startup folders; state comes from `Explorer\StartupApproved`. Switching writes `02 00…` (on) or `03 00 00 00 + FILETIME` (off), exactly like Task Manager. | Only for all-users entries |

### Cleanup rules

- Only the contents of a category directory are deleted; the directory itself, its parent and anything outside the category's roots stay untouched.
- Reparse points (junctions, symlinks) are never followed and never deleted.
- Files in `%TEMP%` and `C:\Windows\Temp` are only removed when they are older than 24 hours; the shown size already excludes newer files.
- Read-only files are made writable and deleted; files locked by another process are skipped and reported as “Locked, skipped”.
- Files whose names contain `unattend` (for example `Unattend.xml` under `Panther`) are kept.
- Excluded folders are skipped during measuring and cleaning.

### Advanced categories

These are off by default, run only in the elevated helper and are never part of scheduled auto-clean:

- **Prefetch data** — removes the traces in `Windows\Prefetch`; programs may start a little slower until Windows rebuilds them.
- **Previous Windows installation** — removes `Windows.old`, `$WINDOWS.~BT` and `$WINDOWS.~WS` after taking ownership (`takeown` + `icacls`); rolling back to the previous Windows version becomes impossible.
- **Hibernation file** — runs `powercfg /h off`, which deletes `hiberfil.sys` and turns hibernation and Fast Startup off. Re-enable with `powercfg /h on` as administrator. The category is only shown while `hiberfil.sys` exists.
- **Old restore points** — deletes every Volume Shadow Copy except the newest one on each volume with `vssadmin delete shadows /shadow={id} /quiet`. Only shown when at least two copies exist.

### Recycle Bin

The Recycle Bin category empties the current user's Recycle Bin (`SHEmptyRecycleBinW`). Other users' Recycle Bins are not touched. The category is selected by default for manual cleans and is off by default in scheduled auto-clean.

### Where Rinse keeps its files

Rinse keeps its data next to `rinse.exe` (for the installer: `C:\Program Files\Rinse\`):

- `logs\rinse.log` — log (rotated to `rinse.log.1` at 5 MB); this folder is writable by all users so the non-elevated UI can write its log.
- `history.json` — local cleanup history (last 200 runs), written by the non-elevated UI.
- `settings.json` — all user settings (theme, language, startup scan, background checks and interval, auto-clean and its categories, exclusions, start minimized, large-file threshold), owned by Rust and shared by the UI and the tray/background worker. The installer creates an empty `{}` file with write access for Users; an empty placeholder is treated as missing so upgrades can migrate the old files.
- `notifications.json` — state of the junk notification deduplication (last notified amount and time), shared by the UI and background worker.
- `background.json` — legacy settings file from older versions. It is only read when `settings.json` is missing or still an empty installer placeholder and is not written by current versions.

Settings are stored by Rust; the WebView's `localStorage` is only read once to migrate old `rinse.*` keys into `settings.json`, after which those legacy keys are removed and only the migration marker remains in local storage. Nothing is written to `%ProgramData%` or the registry, except the optional autostart entry (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `Rinse`) and the startup switches you change yourself.

## Privacy and network endpoints

Rinse has **no telemetry, no analytics, no crash reporting and no accounts**. It contacts the network only to check for and download Rinse updates:

| Purpose | Hosts |
|---|---|
| App updates | `github.com` (and GitHub release asset hosts) — `releases/latest/download/latest.json` |
| Links opened in your browser (only when you click them in About) | `github.com`, `korowin.win` |

Cleaning, file search and startup management work completely offline. The Updater download is verified with the Tauri updater signature (minisign public key embedded in the app).

## Safety notes

- The UI runs without administrator rights; privileged operations run in a short-lived elevated helper started through UAC over a random named pipe. The helper only accepts category ids and startup entry identifiers — never filesystem paths to delete — and checks that the pipe belongs to the Rinse executable.
- The largest-files tool only moves regular files to the Recycle Bin. Each path is re-validated right before moving: any junction or symlink in the path is rejected, 8.3 short names are resolved, the real path is compared against protected locations and exclusions, and the verified canonical path is what gets recycled.
- Cancellation is cooperative and only happens at safe points between categories or files; the current file operation completes and special operations that have already started (Recycle Bin, hibernation, restore points, `Windows.old`) are never interrupted.
- Scheduled auto-clean never runs elevated, never touches system or advanced categories, and never touches excluded folders. It is off by default.
- Cleanup is permanent for junk categories, like Windows Disk Cleanup: the confirmation dialog lists every selected category, the total size and warnings for advanced operations. Excluded folders are never touched.
- Rinse is not affiliated with Microsoft, Google, Mozilla, Opera, Discord, Slack or any other vendor mentioned in the category descriptions. All trademarks belong to their owners.
- The software is provided “as is”, without warranty — see [LICENSE](LICENSE).

## Testing status and known limitations

<details>
<summary>Tested configuration and known gaps</summary>

Unit tests cover the cleanup core (path patterns, exclusions, measuring, tolerant deletion including locked files, read-only files and junctions, settings normalization and legacy migration, notification deduplication, cancellation at safe points, the helper protocol including `cancel`, history, the largest-files scanner and its truncation, startup blob encoding, command-line parsing, restore-point selection) and the UI (selection rules, Clean table, confirmation dialogs, Largest files tab, Startup tab, Settings dialog including import/export, toasts, modal presence, hotkeys, i18n parity and placeholders).

Playwright end-to-end tests run the real React app against a mocked Tauri IPC bridge and cover scanning and cleaning with progress, cancelling scans and cleaning, largest-file search and cancellation, settings editing (including the disabled toggle regression), settings copy/import, legacy localStorage migration, notification click actions, and axe accessibility checks on the main screen and settings. CI also runs the `src-tauri` unit tests and the E2E suite on `windows-latest`.

Checked on Windows 11 and Windows 10 (x64):

- the app starts, scans user-level categories automatically, registers the tray icon and writes `logs\rinse.log`;
- system and advanced categories through the elevated helper (UAC prompt per check or clean): measuring, a mixed user + system clean with locked files reported as partial, Prefetch, `powercfg /h off` (hibernation file removed), old restore points (the newest copy kept), and history entries — all as designed; `Windows.old` was not present on the test PC;
- switching a per-user Run entry (no UAC) and an all-users Run entry (through the helper, with UAC): the `StartupApproved` values and the UI switches matched and the entries were restored;
- background mode (`RINSE_BACKGROUND_INTERVAL_SECS` dev override): closing the window destroys WebView2 while `rinse.exe` stays in the tray, the last scan is cached for the recreated window, `--minimized` runs a silent startup scan, and the scheduled Rust tick scans, updates the tooltip and runs auto-clean (recorded in `history.json` as `auto_clean`, with the Recycle Bin untouched unless enabled);
- largest files: directory scan, top-500 list, a file moved to the Recycle Bin and recorded in the history;
- the ignored live tests for moving a file to the Recycle Bin and toggling a per-user Run entry;
- release pipeline (NSIS installer, updater signature, `latest.json`) and in-app self-updates on v0.1.0 and v0.2.0.

Not verified on real hardware yet:

- removing `Windows.old` / `$WINDOWS.~BT` (not present on the test PC) — covered by unit tests only;
- clicking real Windows toast notifications (delivery and the `on_action` click path are not exercised by an automated live test; the pending-action handling is covered by the Playwright IPC mock and the Rust wiring is covered by compilation);
- autostart at sign-in (`HKCU\...\Run` with `--minimized`);
- non-x64 builds.

If you run into a problem in one of these areas, open an issue with the relevant lines from `logs\rinse.log` (for the installer: `C:\Program Files\Rinse\logs\rinse.log`).

</details>

## Build from source

Prerequisites: Windows 10/11 x64, [Node.js](https://nodejs.org) 26 LTS+, [pnpm](https://pnpm.io) 12+, Rust stable (MSVC toolchain) and Visual Studio Build Tools with the “Desktop development with C++” workload, WebView2 runtime.

```powershell
pnpm install
pnpm tauri dev      # run the app (UAC appears only for system/advanced categories and all-users startup entries)
pnpm check          # i18n key parity and version consistency
pnpm typecheck
pnpm test           # frontend unit tests (vitest)
pnpm build          # typecheck + production frontend build
pnpm test:e2e       # Playwright E2E + axe checks against mocked Tauri IPC
cargo fmt --manifest-path crates/rinse-core/Cargo.toml --check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path crates/rinse-core/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib   # unit tests
cargo test --manifest-path src-tauri/Cargo.toml --lib           # background worker tests
pnpm tauri build    # NSIS installer in src-tauri/target/release/bundle/nsis/
```

The app manifest is `asInvoker`: the UI runs as a normal user and privileged operations are delegated to an elevated helper (the same executable started with `--helper --pipe <name>`). All logic that can be tested without elevation lives in the `rinse-core` crate.

Release builds produce updater artifacts and therefore need the updater signing key:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "C:\path\to\rinse.key"   # or the key content
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""               # if the key has a password
pnpm tauri build
```

Useful environment variables for development:

- `RINSE_DATA_DIR` — override the data root (logs, history, `settings.json`, `notifications.json`); by default they live in the folder that contains the executable.
- `RINSE_BACKGROUND_INTERVAL_SECS` — development only: shortens the background check timer (seconds, at least 5) so background checks and scheduled auto-clean can be verified without waiting for hours.
- `RUST_LOG` — log filter (default `info`).

Some Rust tests are marked `#[ignore]` because they touch the host machine (the real Recycle Bin, the HKCU `Run` key or live WMI), for example:

```powershell
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib -- --ignored --nocapture
```

## Project layout

```
src/                     React + TypeScript UI (components, hooks, settings, tabs, dialogs,
                         split CSS sections, i18n dictionaries)
tests/e2e/               Playwright E2E tests and the mocked Tauri IPC bridge
crates/rinse-core/       Rust core: cleanup category registry, path patterns, exclusions,
                         measuring and deletion, Recycle Bin / hibernation / restore points /
                         Windows.old cleaners, largest-files scanner, startup entries,
                         helper protocol, settings, notification dedup, history
src-tauri/               Tauri shell: commands, elevated helper, tray, per-machine NSIS bundle
docs/                    Category reference, release and winget notes
packaging/winget/        winget manifest templates
scripts/                 Icon generation, i18n and version checks
.github/workflows/       CI and release pipelines
```

## Contributing

Bug reports, new cleanup categories, fixes, translations and documentation improvements are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). For security issues please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

[MIT](LICENSE) © 2026 Korowin
