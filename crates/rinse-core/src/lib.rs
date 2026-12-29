//! Core logic of Rinse, independent of Tauri so it can be unit-tested without elevation.
//!
//! Modules:
//! - [`categories`] — cleanup category registry (ids, groups, flags, targets);
//! - [`pattern`] — `%VAR%` and `*` path pattern expansion;
//! - [`exclusions`] — user exclusions (normalization and prefix checks);
//! - [`delete`], [`scan`], [`clean`] — measuring and cleaning categories;
//! - [`recycle`], [`hibernation`], [`restore_points`], [`windows_old`] — special categories;
//! - [`large_files`] — largest-files search and Recycle Bin deletion;
//! - [`startup`] — startup entries (Run keys, Startup folders, StartupApproved);
//! - [`helper`] — NDJSON protocol with the elevated helper process;
//! - [`settings`], [`notifications`] — Rust-owned settings and notification dedup state;
//! - [`model`], [`errors`], [`state`], [`paths`], [`log`], [`history`], [`links`], [`decode`],
//!   [`process`], [`autostart`], [`clipboard`] — shared plumbing.

pub mod autostart;
pub mod categories;
pub mod clean;
pub mod clipboard;
pub mod decode;
pub mod delete;
pub mod errors;
pub mod exclusions;
pub mod helper;
pub mod hibernation;
pub mod history;
pub mod large_files;
pub mod links;
pub mod log;
pub mod model;
pub mod notifications;
pub mod paths;
pub mod pattern;
pub mod process;
pub mod recycle;
pub mod restore_points;
pub mod scan;
pub mod settings;
pub mod startup;
pub mod state;
pub mod windows_old;
