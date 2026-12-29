# AGENTS.md

Instructions for coding agents working in the Rinse repository. Read `README.md`,
`CONTRIBUTING.md`, `SECURITY.md`, `docs/categories.md`, `docs/releasing.md` and `docs/winget.md`
before changing behaviour.

## Project summary

Rinse is a lightweight Windows cleanup utility built with Rust, Tauri 2 and React/TypeScript
(Vite). It:

- measures and cleans junk categories (`user`, `system`, `advanced`);
- finds large files and moves them to the Recycle Bin (never permanently deletes them);
- lists startup entries and switches them on/off without deleting them;
- runs in the system tray. Closing the window destroys the WebView2 window; background checks,
  auto-clean, notifications and app-update checks continue in the Rust process.

The UI runs non-elevated (`asInvoker`). Privileged operations (system/advanced categories,
all-users startup entries) go through the same executable started as `--helper --pipe <name>`
over UAC and a random named pipe.

No telemetry, accounts or analytics. The only network requests are the GitHub updater check and
links the user explicitly opens.

## Ground rules (never break these)

- **Language:** code, comments, logs, docs and commit messages are English. UI text lives only in
  `src/locales/*.json` and is reached through `t("...")`.
- **Errors:** Rust never returns user-facing prose. Add an `ErrorCode` variant in
  `crates/rinse-core/src/errors.rs`, return it with optional `params`/`detail`, and add
  `errors.<snake_case>` to every locale. `pnpm check` enforces this.
- **Deletion safety:** a category may delete only inside the contents of its own resolved
  targets. Never accept filesystem paths from the frontend for junk cleaning; the elevated helper
  receives category ids only and resolves targets itself. Never follow or delete reparse points
  (junctions/symlinks). Respect exclusions while measuring and cleaning. Locked/access-denied files
  are skipped, never force-unlocked; never terminate processes.
- **Large files:** validation is repeated right before each move. Only `ITransferSource` recycling
  is allowed — there is no permanent-delete fallback. Junctions/symlinks, 8.3 aliases and paths
  outside allowed locations are rejected.
- **Startup entries:** never delete `Run` values or Startup folder items. Write the
  `StartupApproved` blob exactly like Task Manager, only for entries that exist.
- **Helper protocol:** privileged requests carry category ids / startup entry identifiers, never
  paths. The helper verifies pipe ownership and allowed ids; keep these checks intact and update
  helper tests with any protocol change.
- **Privacy:** no telemetry. Adding any network endpoint requires updating the allowlists, the
  README privacy table and `SECURITY.md` if the threat model changes.
- **Logging:** `tracing` only; log lines are English. Never log file contents, secrets or tokens.
- **Install model:** per-machine NSIS install (`installMode = "perMachine"`, `Scope: machine` in
  winget), data next to `rinse.exe` (`C:\Program Files\Rinse` in the installed app). The UI is
  non-elevated, so files it writes next to the exe need write ACLs in `installer-hooks.nsh` (like
  `logs/`, `history.json`, `background.json`).
- **When in doubt, leave a file alone rather than delete it.**

## Repository layout

```
src/                     React + TypeScript UI
  App.tsx                state orchestration and layout
  components/            tabs, tables, dialogs, toasts, switches, modal shell
  lib/                   ipc.ts (typed Tauri wrappers), preferences.ts, clean.ts, sort/search,
                         format, hotkeys, notifications, diagnostics, useAppUpdater
  locales/               en.json, ru.json (source of truth for keys: en.json)
  i18n.ts, theme.ts      language/theme handling; styles.css
crates/rinse-core/       all testable logic: categories registry, path patterns, exclusions,
                         measuring/cleaning, recycle/hibernation/restore points/Windows.old,
                         largest files, startup entries, helper protocol, history, errors, paths
src-tauri/               Tauri shell: commands, elevated helper transport, tray, background worker,
                         NSIS hooks, Tauri config and capabilities
docs/                    categories.md, releasing.md, winget.md
packaging/winget/        manifest templates
scripts/                 i18n/version checks, icon generation
.github/workflows/       CI and release pipelines
```

## Architecture notes

- `crates/rinse-core` must stay independent of Tauri so it can be unit-tested. All parsing,
  cleanup rules, scanning, validation, history and protocol logic belong there.
- `src-tauri/src/lib.rs` registers plugins, commands, tray and window lifecycle; `--helper` is
  dispatched before Tauri starts. `commands.rs` is a thin adapter over `rinse-core`; `elevated.rs`
  starts the helper with `runas` and speaks NDJSON over the named pipe; `background.rs` owns the
  tray-only worker, `background.json` preferences, scans, auto-clean and notifications; `tray.rs`
  owns the tray menu/timer; `window.rs` creates the main window on demand.
- Background work must not assume a window exists. When the window is alive the scheduled check
  emits `EVENT_BACKGROUND_CHECK` and the UI runs the scan; without a window Rust scans directly.
  The last scan is cached for the window recreated from the tray.
- **Settings today:** UI preferences live in WebView `localStorage` (`rinse.*` keys) and are
  mirrored to `background.json` for tray-only mode via `sync_background_prefs`. A new setting
  normally touches `src/lib/preferences.ts`, `BackgroundPrefs` and `background.rs`,
  `BackgroundPrefsPayload` in `src/lib/ipc.ts`, App state and `SettingsDialog`. If you migrate
  settings to a single Rust-owned store, keep legacy migration and update these instructions.
- `src/lib/ipc.ts` is the single typed boundary for Tauri commands/events. Rust errors are stable
  codes translated by `ErrorText`; don't match on error prose.
- `docs/categories.md` must stay in sync with the `CATEGORIES` registry and locale keys.

## Environment and commands

Prerequisites: Windows 10/11 x64, Node.js 26 LTS+, pnpm 12+, Rust stable (MSVC), Visual Studio
Build Tools ("Desktop development with C++") and WebView2.

```powershell
pnpm install
pnpm tauri dev

pnpm check          # i18n key parity + version consistency
pnpm typecheck
pnpm test           # Vitest frontend tests
pnpm build          # typecheck + production frontend build

cargo fmt --manifest-path crates/rinse-core/Cargo.toml --check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path crates/rinse-core/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

Useful environment variables for development:

- `RINSE_DATA_DIR` — scratch data root (logs, history, `background.json`); use a temp directory
  for experiments so you don't touch a real installation.
- `RINSE_BACKGROUND_INTERVAL_SECS` — development-only background timer override (minimum 5s).
- `RUST_LOG` — tracing filter (default `info`).

Ignored live tests touch the real Recycle Bin, the current user's `Run` key and live WMI. Run
them only deliberately and never as a casual side effect:

```powershell
cargo test --manifest-path crates/rinse-core/Cargo.toml --lib -- --ignored --nocapture
```

CI runs on `windows-latest`: `pnpm check`, typecheck, Vitest, build, Rust fmt/clippy and
`rinse-core` unit tests. When adding E2E tests, update CI to run them as well.

## Common tasks

- **Add/change a cleanup category:** edit `CATEGORIES` in
  `crates/rinse-core/src/categories.rs`; add `categories.<id>.name` and `.description` (and
  `hint`/`warning` when needed) to every locale; update `docs/categories.md` (and README tables
  when defaults/paths change); add unit tests. Advanced categories are off by default and never
  auto-cleaned; they must explain consequences in `categories.<id>.warning`.
- **Add a language:** copy `src/locales/en.json`, keep keys and `{{placeholders}}`, set
  `meta.locale`; register in `src/i18n.ts` and `src/i18n.test.ts`; update Rust tray/notification
  strings and language mapping in `src-tauri/src/background.rs`; update `CONTRIBUTING.md`; run
  `pnpm check` and `pnpm test`.
- **Add a Tauri command:** implement logic in `rinse-core` where testable; add a thin command in
  `src-tauri/src/commands.rs`; register it in `lib.rs` `generate_handler!`; add typed wrapper and
  types in `src/lib/ipc.ts`; add tests.
- **Change cleanup/delete logic:** touch core, keep the helper/UI validation boundaries, test
  locked files, junctions, exclusions and partial results; never weaken path checks.
- **UI changes:** preserve the existing design language, keyboard/focus behaviour and reduced
  motion support; add component tests; attach light/dark screenshots in PRs. Keep all visible text
  in locales.
- **Release:** bump the version in `package.json`, `src-tauri/tauri.conf.json`,
  `src-tauri/Cargo.toml` and `crates/rinse-core/Cargo.toml` (`pnpm check:version`), update
  `Cargo.lock` files, add a dated `CHANGELOG.md` section, commit on `main`, tag `v<version>`, push
  the tag, wait for the draft Release workflow, review assets (`Rinse_<version>_x64-setup.exe`,
  `.sig`, `latest.json`), publish with `gh release edit <tag> --draft=false --latest=true`, then
  update winget (see `docs/releasing.md` and `docs/winget.md`). Never reuse a published tag.
- **Docs:** keep the README testing status honest and free of personal PC specifications; state
  exactly what was verified on real builds vs unit/E2E tests.

## Shared context with Drivyn

Rinse is maintained by the same author as `../Drivyn` and shares the updater signing key and UI
design language. Drivyn is a different product: do not copy driver/NVIDIA/winget/HTTP-cache logic
into Rinse. Useful cross-project patterns that fit Rinse are a single Rust-owned settings store,
shared notification dedup, cancel/pause controls, accessibility/focus-trap fixes, Playwright E2E
with a mocked Tauri IPC bridge and additional UI languages.

Known candidate parity work from Drivyn 0.7.0 (confirm scope before starting):

- Rust-owned `settings.json` with one-time migration from `rinse.*` localStorage and
  `background.json`, installer ACLs and copy/import JSON in Settings;
- notification dedup (don't repeat the same junk notification every interval), click opens Rinse
  and "What's new" for app updates, settings hint about tray background checks;
- cancel for scans/cleans/large-file search (including helper control messages); pause only where
  safe, never in the middle of deleting files;
- fix disabled toggle switches exposing the native checkbox: the global
  `input[type="checkbox"]:disabled { opacity: 0.6 }` rule in `src/styles.css` overrides
  `.toggle input { opacity: 0 }`; scope table checkbox styles and keep the native input hidden;
- languages DE/FR/ES/PL; split `App.tsx` and `styles.css`; dialog focus trap/focus restore,
  contrast/forced-colors; Playwright E2E + axe accessibility checks, and run them in CI.

## Definition of done

Before reporting completion:

1. Run the full local check list above (fmt, clippy, core tests, `src-tauri` tests, `pnpm check`,
   typecheck, Vitest, build).
2. Add or update tests for every behaviour change; new safety-sensitive logic needs unit tests.
3. Update locales, docs and `CHANGELOG.md` when user-facing behaviour changes.
4. Be explicit about what was verified on a real Windows build vs only by tests; never claim
   untested flows (UAC helper, tray notifications, autostart, real cleaning) were verified unless
   they were actually exercised.
