# Changelog

All notable changes to Rinse are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-28

### Added

- Clean tab: 8 user-level, 6 system and 4 advanced cleanup categories with sizes and file counts; safe categories selected by default, advanced categories off by default (Prefetch, Windows.old, hibernation file, old restore points) with warnings in the confirmation dialog; excluded folders; local cleanup history.
- Least-privilege execution: the UI runs as a normal user; system and advanced categories are measured and cleaned by the same executable started as an elevated helper over UAC and a named pipe.
- Largest files tab: fast parallel directory scan of all fixed drives (no administrator rights, files are never opened), top 500 list, preview in Explorer, selected files moved to the Recycle Bin only, re-validated before each move.
- Startup tab: registry Run entries (64- and 32-bit views) and Startup folder items with their state; switches write the same `StartupApproved` value Task Manager writes, all-users entries through the elevated helper.
- Tray icon, autostart, periodic background checks without elevation and an optional scheduled auto-clean of safe user-level categories (off by default, never elevated, Recycle Bin off by default).
- English and Russian UI, light and dark themes, in-app self-updates from GitHub Releases, log file and diagnostics.
- Project infrastructure: CI, release and winget workflows, winget manifest templates, docs and scripts.
