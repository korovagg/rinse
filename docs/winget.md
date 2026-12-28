# Publishing Rinse to winget

The winget package identifier is **`Korowin.Rinse`**. The manifest templates live in
`packaging/winget/` and reference the per-machine NSIS installer published on GitHub Releases.
Keep the winget `Scope: machine` in sync with `bundle.windows.nsis.installMode = "perMachine"` in
`src-tauri/tauri.conf.json`. The first manifest submission is in review at
[microsoft/winget-pkgs#520020](https://github.com/microsoft/winget-pkgs/pull/520020).

## Submitting a manifest

1. Download `Rinse_<version>_x64-setup.exe` from the published GitHub Release and compute its
   SHA-256:

   ```powershell
   Get-FileHash .\Rinse_<version>_x64-setup.exe -Algorithm SHA256 | Select-Object -ExpandProperty Hash
   ```

2. Copy the three templates from `packaging/winget/` and replace `{{VERSION}}` (without the leading
   `v`) and `{{SHA256}}` (lower-case hex digest). The file names must be exactly:

   ```
   Korowin.Rinse.yaml
   Korowin.Rinse.installer.yaml
   Korowin.Rinse.locale.en-US.yaml
   ```

3. Submit a pull request to [`microsoft/winget-pkgs`](https://github.com/microsoft/winget-pkgs)
   (Windows Package Manager client required):

   ```powershell
   winget install Microsoft.WingetCreate   # if wingetcreate is not installed yet
   wingetcreate submit .\manifests\k\Korowin\Rinse\<version>\
   ```

   `wingetcreate` has no separate local validation command: `submit` checks the manifest before
   opening the PR, and the winget-pkgs validation pipeline checks it again. All three files share
   one `ManifestVersion`; bump them together if `wingetcreate` targets a newer schema.

   Alternatively, with [Komac](https://github.com/russellbanks/Komac): `komac update Korowin.Rinse --version <version> --urls <installer url> --submit`.

4. Verify on a clean machine:

   ```powershell
   winget install Korowin.Rinse
   winget list Korowin.Rinse
   ```

   The files must land in `C:\Program Files\Rinse` and the uninstall entry must be under
   `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall` (per-machine).

## Updating the manifest for a new release

After a new GitHub Release is published:

```powershell
wingetcreate update Korowin.Rinse --version <new version> --urls https://github.com/korovagg/rinse/releases/download/v<new version>/Rinse_<new version>_x64-setup.exe --submit
```

This updates the version, installer URL and SHA-256 automatically and opens a pull request.

## Automatic manifest updates

`.github/workflows/winget.yml` runs when a GitHub Release is published (or manually via
`workflow_dispatch`) and executes `wingetcreate update --submit` with the release version and
installer URL. It uses the repository secret `WINGET_TOKEN` (classic personal access token with
the `public_repo` scope); without it the workflow only prints a notice.

`wingetcreate update` looks up the current manifest in `microsoft/winget-pkgs`, so
`Korowin.Rinse` must already be merged there. Until the first manifest PR is merged, submit new
versions from `packaging/winget/` with `wingetcreate submit` (see above).

## Notes

- `InstallerSwitches.Silent = /S` and `SilentWithProgress = /S` are the standard NSIS switches;
  Tauri's NSIS installer also supports `/UPDATE` for in-place upgrades performed by Rinse itself.
- Do not change the PackageIdentifier or Publisher after the first submission; both are part of the
  package identity (`Korowin.Rinse`, publisher `Korowin`).
- `AppsAndFeaturesEntries` are not needed: the NSIS installer registers a regular uninstall entry
  with the display name Rinse.
