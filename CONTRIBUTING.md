# Contributing to Rinse

Thanks for wanting to help! Bug reports, new cleanup categories, fixes, new translations and documentation improvements are all welcome.

## Before you start

- For bugs, open an issue using the bug report template and include your Windows version, Rinse version, the affected tab or category and the relevant lines from `logs\rinse.log` in the Rinse folder (for the installer: `C:\Program Files\Rinse\logs\rinse.log`).
- For security problems, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
- For new cleanup categories or larger UI changes, please open an issue first so safety and scope can be discussed.

## Development setup

Prerequisites: Windows 10/11 x64, Node.js 26 LTS+, pnpm 12+, Rust stable (MSVC toolchain), Visual Studio Build Tools with the “Desktop development with C++” workload.

```powershell
pnpm install
pnpm tauri dev
```

The app UI runs non-elevated (`asInvoker`); privileged operations (system and advanced categories, all-users startup entries) are delegated to an elevated helper, so a UAC prompt appears only for those actions. For development you can point the app at a scratch data directory and shorten the background timer:

```powershell
$env:RINSE_DATA_DIR = "$env:TEMP\rinse-dev"
$env:RINSE_BACKGROUND_INTERVAL_SECS = "15"   # dev only: background checks every 15 seconds
```

## Checks to run before a pull request

```powershell
pnpm check                                             # i18n key/placeholder parity + version consistency
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e                                          # Playwright + axe against mocked Tauri IPC
cargo fmt --manifest-path crates/rinse-core/Cargo.toml --check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path crates/rinse-core/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

The first E2E run needs Playwright Chromium: `pnpm exec playwright install chromium`. All testable logic lives in the `rinse-core` crate; the Tauri shell is a thin adapter around it (commands, elevated helper transport, tray).

Live tests (the real Recycle Bin, the HKCU `Run` key, live WMI) are ignored by default:

```powershell
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib -- --ignored --nocapture
```

CI runs the same checks on `windows-latest` for every pull request, including the `src-tauri` unit tests and the Playwright E2E suite.

## Project conventions

- **Language:** all code, identifiers, comments, logs, documentation and commit messages are in English. UI text exists only in `src/locales/*.json` and is referenced through `t("...")`; backend errors are structured codes (`ErrorCode` in `crates/rinse-core/src/errors.rs`) translated by the frontend. Rust-side tray labels, tooltips and notifications live in `src-tauri/src/background.rs` and cover all supported languages.
- **Error messages:** never return user-facing prose from Rust. Add an `ErrorCode` variant, use it in code, and add `errors.<snake_case>` to **every** locale — `pnpm check` fails otherwise. Placeholders like `{{count}}` must match `en.json` in every locale.
- **Settings:** `settings.json` is owned by Rust (`crates/rinse-core/src/settings.rs`). The UI loads it through `get_settings` and saves every change through `save_settings`; do not persist settings in `localStorage` (it is only read once to migrate legacy `rinse.*` keys). New settings need Rust normalization, TypeScript normalization in `src/lib/settings.ts`, and tests on both sides.
- **Deletion safety:** a category may only delete inside the directories its own targets resolve to (or inside the category's own special-cleaner rules). Never accept filesystem paths from the frontend for junk cleaning — the elevated helper receives category ids only. Never follow or delete reparse points. Respect exclusions in both measuring and cleaning. The largest-files tool moves files to the Recycle Bin only; validation is repeated right before moving.
- **Cancellation:** long-running scans and cleans check cancellation only at safe points (between categories and files); the current file operation completes. Special operations (Recycle Bin, hibernation, restore points, Windows.old) are never interrupted once started. The elevated helper receives `cancel` only as a control message on the same verified named pipe.
- **Notifications:** junk notifications are deduplicated in Rust (`notifications.json`); clickable notifications carry `extra.kind` so the Rust `on_action` handler can route an update click to “What's new”.
- **Startup entries:** never delete `Run` values or Startup folder items; only write the `StartupApproved` blob like Task Manager does, and only for entries that exist.
- **Logging:** `tracing` only; never log file contents or secrets.
- **Tests:** new cleanup rules, pattern handling, exclusion logic, selection rules and parsers need unit tests next to the code; UI behaviour needs component tests in `src/**/*.test.tsx`; user flows need Playwright E2E tests in `tests/e2e/`.

## Changing cleanup categories

- Category ids, groups, flags and targets live in `crates/rinse-core/src/categories.rs`; exact paths and safety reasoning are documented in [docs/categories.md](docs/categories.md).
- A new category needs: a registry entry (with group, `default_checked`, `auto_clean`), `categories.<id>.name` and `.description` in every locale, documentation in `docs/categories.md` (and the README table when defaults change), and tests.
- Advanced categories are off by default, never auto-cleaned and must explain their consequences in `categories.<id>.warning`.
- When in doubt, leave a file alone rather than delete it.

## Translations

The UI ships in English, Russian, German, French, Spanish and Polish. To add a language:

1. Copy `src/locales/en.json` to `src/locales/<code>.json` and translate the values (keep the keys and `{{placeholders}}` intact; set `meta.locale` to your code).
2. Register the language in `src/i18n.ts` (`SUPPORTED_LANGUAGES` and `resources`), add it to the supported language lists in `crates/rinse-core/src/settings.rs` and add its tray/notification strings in `src-tauri/src/background.rs`.
3. Run `pnpm check` and `pnpm test` — key and placeholder parity is enforced.

Keep translations natural; product names (Rinse, Chrome, Edge, Firefox, Discord, Task Manager, etc.) stay as they are.

## Pull requests

- Keep pull requests focused; describe what changed and how you verified it.
- UI changes: attach a screenshot in light or dark theme.
- By contributing you agree that your contribution is licensed under the MIT License.
