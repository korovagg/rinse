# Cleanup categories

The single source of truth for category ids, groups, flags and targets is
`crates/rinse-core/src/categories.rs`. This page documents what each category touches and why it
is considered safe. Names and descriptions live in `src/locales/*.json` under `categories.<id>`.

## Groups

- **User** — measured and cleaned by the non-elevated UI process. Selected by default when they
  contain something.
- **System** — measured and cleaned by the elevated helper (one UAC prompt per check or clean).
  Safe Windows-level junk; selected by default when measured.
- **Advanced** — measured and cleaned by the elevated helper, **off by default**, never part of
  scheduled auto-clean, and explained in the confirmation dialog.

Optional categories are only listed when they apply: `hibernation` needs `hiberfil.sys`,
`restore_points` needs at least two shadow copies, `windows_old` needs at least one previous
installation folder.

## User-level categories

| id | Default | Auto-clean | What it cleans |
|---|---|---|---|
| `user_temp` | on | yes | Contents of `%TEMP%`; files modified within the last 24 hours are kept. |
| `recycle_bin` | on | no (opt-in) | Current user's Recycle Bin via `SHQueryRecycleBinW` / `SHEmptyRecycleBinW` (no confirmation, no sound, no progress UI). |
| `browser_cache` | on | yes | Chromium-based browsers (Chrome, Edge, Brave, Vivaldi, Yandex): every profile's `Cache`, `Code Cache`, `GPUCache` and the shared `ShaderCache` / `GrShaderCache` under `%LOCALAPPDATA%\<Vendor>\<Browser>\User Data`. Firefox: `%LOCALAPPDATA%\Mozilla\Firefox\Profiles\*\cache2` and `startupCache`. Opera and Opera GX: `%LOCALAPPDATA%\Opera Software\Opera *\Cache`. History, cookies, passwords and bookmarks live elsewhere and are never touched. |
| `app_cache` | on | yes | Discord (Stable, PTB, Canary), Slack and Microsoft Teams (classic): `Cache`, `Code Cache`, `GPUCache` under `%APPDATA%`. |
| `error_reports` | on | yes | Contents of `%LOCALAPPDATA%\Microsoft\Windows\WER`. |
| `crash_dumps` | on | yes | Contents of `%LOCALAPPDATA%\CrashDumps`. |
| `gpu_cache` | on | yes | `%LOCALAPPDATA%\D3DSCache`, `NVIDIA\DXCache`, `NVIDIA\GLCache`, `AMD\DxCache`, `AMD\GLCache`, `Intel\ShaderCache`. |
| `inet_cache` | on | yes | Contents of `%LOCALAPPDATA%\Microsoft\Windows\INetCache`. |

Browser and app caches are rebuilt on demand. Files held open by a running browser or app are
skipped and counted as skipped.

## System categories (elevated)

| id | Default | Auto-clean | What it cleans |
|---|---|---|---|
| `windows_temp` | on | no | Contents of `%SystemRoot%\Temp`; files modified within the last 24 hours are kept. |
| `windows_update_cache` | on | no | Contents of `%SystemRoot%\SoftwareDistribution\Download`. Update services are not stopped; files in use are skipped and Windows Update downloads them again when needed. |
| `delivery_optimization` | on | no | Contents of `%SystemRoot%\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache` and `%SystemRoot%\SoftwareDistribution\DeliveryOptimization`. |
| `system_error_reports` | on | no | Contents of `%PROGRAMDATA%\Microsoft\Windows\WER`. |
| `memory_dumps` | on | no | `%SystemRoot%\Minidump` (contents), `%SystemRoot%\LiveKernelReports` (contents) and the single file `%SystemRoot%\MEMORY.DMP`. |
| `windows_logs` | on | no | Contents of `%SystemRoot%\Logs` and `%SystemRoot%\Panther`; files whose names contain `unattend` are kept. |

## Advanced categories (elevated, off by default)

| id | What it does | Warning |
|---|---|---|
| `prefetch` | Contents of `%SystemRoot%\Prefetch`. | Programs may start a little slower until Windows rebuilds the traces. |
| `windows_old` | `%SystemDrive%\Windows.old`, `$WINDOWS.~BT` and `$WINDOWS.~WS`: `takeown /F <dir> /R /A /D Y`, `icacls <dir> /grant *S-1-5-32-544:F /T /C /Q`, then recursive deletion of the contents and the folder itself. Only folders that exist are offered. | Rolling back to the previous version of Windows becomes impossible. |
| `hibernation` | `powercfg.exe /h off`; shown only while `%SystemDrive%\hiberfil.sys` exists. Re-enable with `powercfg /h on` as administrator. | Hibernation and Fast Startup are turned off. |
| `restore_points` | Volume Shadow Copies from WMI (`Win32_ShadowCopy`, `Win32_ShadowStorage`): every copy except the newest one per volume is deleted with `vssadmin.exe delete shadows /shadow={id} /quiet`. Shown only when at least two copies exist. | Only the newest restore point remains. |

## Safety rules applied to every category

- Only the **contents** of a target directory are deleted. The directory itself, its parents and
  anything outside the category's own pattern list are never touched. The elevated helper never
  receives paths from the UI — it resolves the targets of the requested category ids itself.
- Reparse points (junctions, symlinks) are skipped while measuring and while deleting; they are
  never followed and never deleted.
- User exclusions (Settings → Excluded folders) are absolute folder paths without wildcards;
  anything at or below them is skipped while measuring and while cleaning, in both processes. The
  backend normalizes and drops invalid entries before use.
- Locked or access-denied files are skipped and counted; Rinse never terminates processes or
  force-unlocks files.
- Read-only files are made writable and deleted on a second attempt.
- Cancellation is checked between categories and between files; the current file operation
  completes and unfinished categories are reported as `cancelled` instead of `done`.
- `freed_bytes` is the sum of the sizes of files that were actually deleted. For the Recycle Bin
  it is the change in the bin's reported size, for hibernation the size of the removed
  `hiberfil.sys`, and for restore points the change in shadow storage usage. Special categories
  are never interrupted once started, so their result is always complete; file categories
  cancelled part-way report only the bytes actually freed before cancellation.

## Adding or changing a category

1. Edit `CATEGORIES` (or the target list it references) in `crates/rinse-core/src/categories.rs`.
2. Add `categories.<id>.name` and `categories.<id>.description` (and `hint` / `warning` when
   needed) to every locale in `src/locales/`.
3. Update this file and the table in `README.md` when the paths or behaviour change.
4. `cargo test --manifest-path crates/rinse-core/Cargo.toml --lib` checks registry invariants
   (unique snake_case ids, group order, advanced categories off by default and never auto-cleaned,
   auto-clean only for user categories); `pnpm check` checks locale parity.
