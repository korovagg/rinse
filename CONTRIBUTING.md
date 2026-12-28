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
pnpm check                                             # i18n key parity + version consistency
pnpm typecheck
pnpm test
pnpm build
cargo fmt --manifest-path crates/rinse-core/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path crates/rinse-core/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib
```

All testable logic lives in the `rinse-core` crate; the Tauri shell is a thin adapter around it (commands, elevated helper transport, tray).

Live tests (the real Recycle Bin, the HKCU `Run` key, live WMI) are ignored by default:

```powershell
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib -- --ignored --nocapture
```

CI runs the same checks on `windows-latest` for every pull request.

## Project conventions

- **Language:** all code, identifiers, comments, logs, documentation and commit messages are in English. UI text exists only in `src/locales/*.json` and is referenced through `t("...")`; backend errors are structured codes (`ErrorCode` in `crates/rinse-core/src/errors.rs`) translated by the frontend.
- **Error messages:** never return user-facing prose from Rust. Add an `ErrorCode` variant, use it in code, and add `errors.<snake_case>` to **every** locale — `pnpm check` fails otherwise.
- **Deletion safety:** a category may only delete inside the directories its own targets resolve to (or inside the category's own special-cleaner rules). Never accept filesystem paths from the frontend for junk cleaning — the elevated helper receives category ids only. Never follow or delete reparse points. Respect exclusions in both measuring and cleaning. The largest-files tool moves files to the Recycle Bin only; validation is repeated right before moving.
- **Startup entries:** never delete `Run` values or Startup folder items; only write the `StartupApproved` blob like Task Manager does, and only for entries that exist.
- **Logging:** `tracing` only; never log file contents or secrets.
- **Tests:** new cleanup rules, pattern handling, exclusion logic, selection rules and parsers need unit tests next to the code; UI behaviour needs component tests in `src/**/*.test.tsx`.

## Changing cleanup categories

- Category ids, groups, flags and targets live in `crates/rinse-core/src/categories.rs`; exact paths and safety reasoning are documented in [docs/categories.md](docs/categories.md).
- A new category needs: a registry entry (with group, `default_checked`, `auto_clean`), `categories.<id>.name` and `.description` in every locale, documentation in `docs/categories.md` (and the README table when defaults change), and tests.
- Advanced categories are off by default, never auto-cleaned and must explain their consequences in `categories.<id>.warning`.
- When in doubt, leave a file alone rather than delete it.

## Translations

The UI ships in English and Russian. To add a language:

1. Copy `src/locales/en.json` to `src/locales/<code>.json` and translate the values (keep the keys and `{{placeholders}}` intact; set `meta.locale` to your code).
2. Register the language in `src/i18n.ts` (`SUPPORTED_LANGUAGES` and `resources`).
3. Run `pnpm check` and `pnpm test` — key parity is enforced.

Keep translations natural; product names (Rinse, Chrome, Edge, Firefox, Discord, Task Manager, etc.) stay as they are.

## Pull requests

- Keep pull requests focused; describe what changed and how you verified it.
- UI changes: attach a screenshot in light or dark theme.
- By contributing you agree that your contribution is licensed under the MIT License.
