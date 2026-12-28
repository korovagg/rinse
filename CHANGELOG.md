# Changelog

All notable changes to Rinse are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-28

### Added

- Ported the Drivyn 0.5.0 visual redesign to Rinse: updated light and dark palettes, layered glass surfaces, pill tabs with a sliding indicator and animated counter, redesigned search fields with a `Ctrl+F` shortcut badge and Russian-layout-safe handler, refreshed tables with hover accents, row reveal, collapsible sections, status pills and shimmer progress bars, a unified glass bottom panel with a slide-in log drawer, grouped settings cards with springy switches, segmented theme control and inline interval selector, animated modal enter/exit with a fixed header and scrollable body, and floating auto-hiding toasts for transient successes (cleanup, diagnostics copy, up-to-date check, large-file moves).
- Sorting in the Largest files (file, size, modified) and Startup (name, location, state) tables by clicking column headers.
- Motion polish across banners, rows, tabs, toggles, settings cards, log lines, toasts and theme switching (View Transitions API cross-fade); all animation is disabled or shortened for users with the reduced-motion preference.

### Fixed

- "Show in Explorer" in Largest files now opens the file's folder and selects the file instead of opening Documents.
- The search magnifier no longer spins during a large-file scan; the button shows a plain spinner instead.
- Spacing before the System/Advanced badge in the clean confirmation dialog, and the Largest files empty state now uses the folder-search icon.

### Changed

- Rinse now destroys the WebView2 window when closed to the tray and recreates it on demand, so only the lightweight native process stays in the background; periodic user-level scans, scheduled auto-clean, app update checks, tray tooltip, tray labels and notifications run in Rust without a window, and the last scan result is cached so the reopened window shows results immediately (with a pending tray "Scan for junk" request handled on window mount).
- Background preferences (language, auto-scan, auto-updates, background checks and interval, auto-clean and categories, exclusions) are persisted in `background.json` for tray-only sessions, created with user-write permissions by the installer and removed on uninstall.
- Closing the window during a scan or clean job hides it first and destroys the WebView2 window as soon as the work finishes; reopening from the tray or single-instance cancels the deferred close.
- Settings boolean options now use switches (`role="switch"`) instead of checkboxes; auto-clean categories remain checkboxes.

## [0.1.0] - 2026-12-28

### Added

- Clean tab: 8 user-level, 6 system and 4 advanced cleanup categories with sizes and file counts; safe categories selected by default, advanced categories off by default (Prefetch, Windows.old, hibernation file, old restore points) with warnings in the confirmation dialog; excluded folders; local cleanup history.
- Least-privilege execution: the UI runs as a normal user; system and advanced categories are measured and cleaned by the same executable started as an elevated helper over UAC and a named pipe.
- Largest files tab: fast parallel directory scan of all fixed drives (no administrator rights, files are never opened), top 500 list, preview in Explorer, selected files moved to the Recycle Bin only, re-validated before each move.
- Startup tab: registry Run entries (64- and 32-bit views) and Startup folder items with their state; switches write the same `StartupApproved` value Task Manager writes, all-users entries through the elevated helper.
- Tray icon, autostart, periodic background checks without elevation and an optional scheduled auto-clean of safe user-level categories (off by default, never elevated, Recycle Bin off by default).
- English and Russian UI, light and dark themes, in-app self-updates from GitHub Releases, log file and diagnostics.
- Project infrastructure: CI, release and winget workflows, winget manifest templates, docs and scripts.
