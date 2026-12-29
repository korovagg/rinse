# Release runbook

Rinse releases are built by GitHub Actions on `v*` tags and published manually from a draft. The
updater artifacts are signed with the Tauri updater key, which is what installed copies verify.

## One-time setup

1. **Updater signing key.** `src-tauri/tauri.conf.json` ships the minisign public key of the
   Drivyn project so that both apps share one release key. Add the same secrets to this repository
   (`Settings → Secrets and variables → Actions`):
   - `TAURI_SIGNING_PRIVATE_KEY` — the key content (or a path, but content is what works in CI);
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — the key password, or an empty secret if it has none.

   To use a separate Rinse key instead, generate one with `pnpm tauri signer generate -w
   <path>`, replace `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` with the new public
   key and store the private key in this repository's secrets. Losing the private key means
   already installed copies can no longer verify new updates: they would have to be reinstalled
   manually once with a build containing a new public key.

2. **GitHub Actions** is enabled for the repository (`Settings → Actions → General`). Workflows use
   only the automatic `GITHUB_TOKEN` (`permissions: contents: write` in `release.yml`).

3. **Winget token:** the `Winget` workflow uses the repository secret `WINGET_TOKEN` (classic PAT
   with `public_repo`) to open the manifest update PR after a release is published. See
   [winget.md](winget.md).

## Version numbers

The version must be identical in four files (checked by `pnpm check:version`):

- `package.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`
- `crates/rinse-core/Cargo.toml`

## Release steps

1. Bump the version in all four files, run `pnpm install` (updates `pnpm-lock.yaml` if needed),
   update `Cargo.lock` files if the version is recorded there, and merge the bump to `main`.
2. Add a `CHANGELOG.md` section for the new version (the release workflow checks for it and
   prepends it to the draft release notes).
3. Make sure `main` is green in CI.
4. Tag and push (for example `v0.2.0`):

   ```powershell
   git tag v0.2.0
   git push origin v0.2.0
   ```

5. Wait for the **Release** workflow to finish. It runs all checks, builds the NSIS installer with
   `tauri-action`, and creates a **draft** GitHub Release with:
   - `Rinse_<version>_x64-setup.exe` — the per-machine installer;
   - `Rinse_<version>_x64-setup.exe.sig` — updater signature (generated because
     `bundle.createUpdaterArtifacts` is `true`);
   - `latest.json` — the manifest read by installed copies from
     `https://github.com/korovagg/rinse/releases/latest/download/latest.json`.

   The workflow also prepends the matching `CHANGELOG.md` section to the draft release notes and
   writes it into the `notes` field of `latest.json` (shown in the in-app “What's new” dialog).
6. Review the draft: check the notes and changelog, confirm the installer is present and that the
   file name matches `Rinse_<version>_x64-setup.exe`. Optionally run the installer on a clean VM
   before publishing.
7. **Publish the release** (not a draft, not a prerelease). Only then does `/releases/latest` point
   to it.
8. Update the winget manifest: publishing the release triggers the `Winget` workflow when the
   `WINGET_TOKEN` secret is set; otherwise update it manually (see [winget.md](winget.md)).
9. Verify the self-update path when a previous version is installed: the older app should offer the
   new version on startup (or via “Check for app updates”), verify the signature, install and relaunch.

## Rollback

- Bad installer build: delete the draft (nothing was published) or, if already published, unpublish
  it and publish a new patch release. Never reuse a published tag.
- Bad `latest.json`: installed apps see it as “no update” or a failed check; fix by publishing a
  new release. The URL `/releases/latest` always follows the newest published, non-prerelease release.

## Authenticode signing (optional)

Release installers are not Authenticode-signed yet, so SmartScreen may warn on first launch (see the
README). When a code-signing certificate becomes available, configure Tauri signing
(`bundle.windows.certificateThumbprint`, `digestAlgorithm`, `timestampUrl`) or a custom
`bundle.windows.signCommand`, import the PFX into the runner certificate store before the build,
and add the certificate secrets to the repository. Note that the updater signature (`.sig`) is
independent of Authenticode — both are applied to the same installer.

## Release checklist

- [ ] `LICENSE` copyright holder is up to date (`Korowin`).
- [ ] README privacy table matches the updater endpoint and the `open_url` allowlist
      (`links::ALLOWED_OPEN_HOSTS`).
- [ ] `docs/categories.md` matches `crates/rinse-core/src/categories.rs`.
- [ ] Dependencies are current; `cargo audit` / `pnpm audit` reviewed (optional, not part of CI).
- [ ] Clean-machine check on Windows 10 22H2 and Windows 11, in each supported UI language,
      including system/advanced categories through the elevated helper.
