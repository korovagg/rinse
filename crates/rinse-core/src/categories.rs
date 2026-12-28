//! Registry of cleanup categories. The order of [`CATEGORIES`] is the display order in the UI.
//! Every category id is also an i18n key prefix (`categories.<id>.name` / `.description`).

use crate::model::CategoryGroup;

/// How the files matched by a [`FileTarget`] pattern are treated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetMode {
    /// The pattern resolves to directories; their contents are measured and deleted (the
    /// directory itself stays).
    DirContents,
    /// The pattern resolves to a single file that is measured and deleted.
    File,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileTarget {
    /// Path pattern: `%VAR%` environment references and `*` / `?` wildcards inside one path
    /// segment are supported (see [`crate::pattern`]).
    pub pattern: &'static str,
    pub mode: TargetMode,
    /// Files modified more recently than this many hours are left alone (0 = no age limit).
    pub min_age_hours: u32,
    /// File names containing any of these substrings (case-insensitive) are never touched.
    pub skip_name_parts: &'static [&'static str],
}

const fn dir(pattern: &'static str) -> FileTarget {
    FileTarget {
        pattern,
        mode: TargetMode::DirContents,
        min_age_hours: 0,
        skip_name_parts: &[],
    }
}

const fn old_dir(pattern: &'static str, min_age_hours: u32) -> FileTarget {
    FileTarget {
        pattern,
        mode: TargetMode::DirContents,
        min_age_hours,
        skip_name_parts: &[],
    }
}

const fn file(pattern: &'static str) -> FileTarget {
    FileTarget {
        pattern,
        mode: TargetMode::File,
        min_age_hours: 0,
        skip_name_parts: &[],
    }
}

/// Categories whose contents are not plain folder trees.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpecialKind {
    /// The current user's Recycle Bin (`SHQueryRecycleBinW` / `SHEmptyRecycleBinW`).
    RecycleBin,
    /// `hiberfil.sys` removed with `powercfg /h off`; only offered while the file exists.
    Hibernation,
    /// Old Volume Shadow Copies, all but the newest per volume; only offered when at least two
    /// exist.
    RestorePoints,
    /// `Windows.old`, `$WINDOWS.~BT` and `$WINDOWS.~WS`; only offered while at least one exists.
    WindowsOld,
}

#[derive(Debug, Clone, Copy)]
pub enum CategoryKind {
    Files(&'static [FileTarget]),
    Special(SpecialKind),
}

#[derive(Debug)]
pub struct CategoryDef {
    pub id: &'static str,
    pub group: CategoryGroup,
    pub default_checked: bool,
    /// Part of the default scheduled auto-clean set (user-level categories only).
    pub auto_clean: bool,
    pub kind: CategoryKind,
}

// ---------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------

/// `%TEMP%` holds active installers and freshly written files; anything newer than a day stays.
static USER_TEMP: &[FileTarget] = &[old_dir(r"%TEMP%", 24)];

/// Chromium-based browsers keep HTTP caches in every profile (`Cache`, `Code Cache`, `GPUCache`)
/// and shared shader caches at the `User Data` root. History, cookies and passwords live
/// elsewhere and are never touched.
static BROWSER_CACHE: &[FileTarget] = &[
    dir(r"%LOCALAPPDATA%\Google\Chrome\User Data\*\Cache"),
    dir(r"%LOCALAPPDATA%\Google\Chrome\User Data\*\Code Cache"),
    dir(r"%LOCALAPPDATA%\Google\Chrome\User Data\*\GPUCache"),
    dir(r"%LOCALAPPDATA%\Google\Chrome\User Data\ShaderCache"),
    dir(r"%LOCALAPPDATA%\Google\Chrome\User Data\GrShaderCache"),
    dir(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\Cache"),
    dir(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\Code Cache"),
    dir(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\GPUCache"),
    dir(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\ShaderCache"),
    dir(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\GrShaderCache"),
    dir(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\*\Cache"),
    dir(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\*\Code Cache"),
    dir(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\*\GPUCache"),
    dir(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\ShaderCache"),
    dir(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\GrShaderCache"),
    dir(r"%LOCALAPPDATA%\Vivaldi\User Data\*\Cache"),
    dir(r"%LOCALAPPDATA%\Vivaldi\User Data\*\Code Cache"),
    dir(r"%LOCALAPPDATA%\Vivaldi\User Data\*\GPUCache"),
    dir(r"%LOCALAPPDATA%\Vivaldi\User Data\ShaderCache"),
    dir(r"%LOCALAPPDATA%\Vivaldi\User Data\GrShaderCache"),
    dir(r"%LOCALAPPDATA%\Yandex\YandexBrowser\User Data\*\Cache"),
    dir(r"%LOCALAPPDATA%\Yandex\YandexBrowser\User Data\*\Code Cache"),
    dir(r"%LOCALAPPDATA%\Yandex\YandexBrowser\User Data\*\GPUCache"),
    dir(r"%LOCALAPPDATA%\Yandex\YandexBrowser\User Data\ShaderCache"),
    dir(r"%LOCALAPPDATA%\Yandex\YandexBrowser\User Data\GrShaderCache"),
    dir(r"%LOCALAPPDATA%\Mozilla\Firefox\Profiles\*\cache2"),
    dir(r"%LOCALAPPDATA%\Mozilla\Firefox\Profiles\*\startupCache"),
    dir(r"%LOCALAPPDATA%\Opera Software\Opera *\Cache"),
];

/// Cache folders of chat and collaboration apps (Electron-based, same layout as Chromium).
static APP_CACHE: &[FileTarget] = &[
    dir(r"%APPDATA%\discord*\Cache"),
    dir(r"%APPDATA%\discord*\Code Cache"),
    dir(r"%APPDATA%\discord*\GPUCache"),
    dir(r"%APPDATA%\Slack\Cache"),
    dir(r"%APPDATA%\Slack\Code Cache"),
    dir(r"%APPDATA%\Slack\GPUCache"),
    dir(r"%APPDATA%\Microsoft\Teams\Cache"),
    dir(r"%APPDATA%\Microsoft\Teams\Code Cache"),
    dir(r"%APPDATA%\Microsoft\Teams\GPUCache"),
];

static ERROR_REPORTS: &[FileTarget] = &[dir(r"%LOCALAPPDATA%\Microsoft\Windows\WER")];

static CRASH_DUMPS: &[FileTarget] = &[dir(r"%LOCALAPPDATA%\CrashDumps")];

/// Shader caches are rebuilt by the graphics driver on demand.
static GPU_CACHE: &[FileTarget] = &[
    dir(r"%LOCALAPPDATA%\D3DSCache"),
    dir(r"%LOCALAPPDATA%\NVIDIA\DXCache"),
    dir(r"%LOCALAPPDATA%\NVIDIA\GLCache"),
    dir(r"%LOCALAPPDATA%\AMD\DxCache"),
    dir(r"%LOCALAPPDATA%\AMD\GLCache"),
    dir(r"%LOCALAPPDATA%\Intel\ShaderCache"),
];

static INET_CACHE: &[FileTarget] = &[dir(r"%LOCALAPPDATA%\Microsoft\Windows\INetCache")];

static WINDOWS_TEMP: &[FileTarget] = &[old_dir(r"%SystemRoot%\Temp", 24)];

/// Downloaded Windows Update payloads. Services are not stopped; files in use are skipped and
/// Windows Update downloads them again when needed.
static WINDOWS_UPDATE_CACHE: &[FileTarget] = &[dir(r"%SystemRoot%\SoftwareDistribution\Download")];

static DELIVERY_OPTIMIZATION: &[FileTarget] = &[
    dir(
        r"%SystemRoot%\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache",
    ),
    dir(r"%SystemRoot%\SoftwareDistribution\DeliveryOptimization"),
];

static SYSTEM_ERROR_REPORTS: &[FileTarget] = &[dir(r"%PROGRAMDATA%\Microsoft\Windows\WER")];

static MEMORY_DUMPS: &[FileTarget] = &[
    dir(r"%SystemRoot%\Minidump"),
    file(r"%SystemRoot%\MEMORY.DMP"),
    dir(r"%SystemRoot%\LiveKernelReports"),
];

/// Setup and servicing logs. `unattend*.xml` files under Panther are kept: Windows Setup may
/// still read them during feature updates.
static WINDOWS_LOGS: &[FileTarget] = &[
    FileTarget {
        pattern: r"%SystemRoot%\Logs",
        mode: TargetMode::DirContents,
        min_age_hours: 0,
        skip_name_parts: &["unattend"],
    },
    FileTarget {
        pattern: r"%SystemRoot%\Panther",
        mode: TargetMode::DirContents,
        min_age_hours: 0,
        skip_name_parts: &["unattend"],
    },
];

static PREFETCH: &[FileTarget] = &[dir(r"%SystemRoot%\Prefetch")];

// ---------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------

pub static CATEGORIES: &[CategoryDef] = &[
    // User-level categories: scanned and cleaned without elevation.
    CategoryDef {
        id: "user_temp",
        group: CategoryGroup::User,
        default_checked: true,
        auto_clean: true,
        kind: CategoryKind::Files(USER_TEMP),
    },
    CategoryDef {
        id: "recycle_bin",
        group: CategoryGroup::User,
        default_checked: true,
        // Auto-clean never empties the Recycle Bin unless the user opts in (Settings).
        auto_clean: false,
        kind: CategoryKind::Special(SpecialKind::RecycleBin),
    },
    CategoryDef {
        id: "browser_cache",
        group: CategoryGroup::User,
        default_checked: true,
        auto_clean: true,
        kind: CategoryKind::Files(BROWSER_CACHE),
    },
    CategoryDef {
        id: "app_cache",
        group: CategoryGroup::User,
        default_checked: true,
        auto_clean: true,
        kind: CategoryKind::Files(APP_CACHE),
    },
    CategoryDef {
        id: "error_reports",
        group: CategoryGroup::User,
        default_checked: true,
        auto_clean: true,
        kind: CategoryKind::Files(ERROR_REPORTS),
    },
    CategoryDef {
        id: "crash_dumps",
        group: CategoryGroup::User,
        default_checked: true,
        auto_clean: true,
        kind: CategoryKind::Files(CRASH_DUMPS),
    },
    CategoryDef {
        id: "gpu_cache",
        group: CategoryGroup::User,
        default_checked: true,
        auto_clean: true,
        kind: CategoryKind::Files(GPU_CACHE),
    },
    CategoryDef {
        id: "inet_cache",
        group: CategoryGroup::User,
        default_checked: true,
        auto_clean: true,
        kind: CategoryKind::Files(INET_CACHE),
    },
    // System-level categories: measured and cleaned by the elevated helper, safe by default.
    CategoryDef {
        id: "windows_temp",
        group: CategoryGroup::System,
        default_checked: true,
        auto_clean: false,
        kind: CategoryKind::Files(WINDOWS_TEMP),
    },
    CategoryDef {
        id: "windows_update_cache",
        group: CategoryGroup::System,
        default_checked: true,
        auto_clean: false,
        kind: CategoryKind::Files(WINDOWS_UPDATE_CACHE),
    },
    CategoryDef {
        id: "delivery_optimization",
        group: CategoryGroup::System,
        default_checked: true,
        auto_clean: false,
        kind: CategoryKind::Files(DELIVERY_OPTIMIZATION),
    },
    CategoryDef {
        id: "system_error_reports",
        group: CategoryGroup::System,
        default_checked: true,
        auto_clean: false,
        kind: CategoryKind::Files(SYSTEM_ERROR_REPORTS),
    },
    CategoryDef {
        id: "memory_dumps",
        group: CategoryGroup::System,
        default_checked: true,
        auto_clean: false,
        kind: CategoryKind::Files(MEMORY_DUMPS),
    },
    CategoryDef {
        id: "windows_logs",
        group: CategoryGroup::System,
        default_checked: true,
        auto_clean: false,
        kind: CategoryKind::Files(WINDOWS_LOGS),
    },
    // Advanced operations: never selected by default and never part of auto-clean.
    CategoryDef {
        id: "prefetch",
        group: CategoryGroup::Advanced,
        default_checked: false,
        auto_clean: false,
        kind: CategoryKind::Files(PREFETCH),
    },
    CategoryDef {
        id: "windows_old",
        group: CategoryGroup::Advanced,
        default_checked: false,
        auto_clean: false,
        kind: CategoryKind::Special(SpecialKind::WindowsOld),
    },
    CategoryDef {
        id: "hibernation",
        group: CategoryGroup::Advanced,
        default_checked: false,
        auto_clean: false,
        kind: CategoryKind::Special(SpecialKind::Hibernation),
    },
    CategoryDef {
        id: "restore_points",
        group: CategoryGroup::Advanced,
        default_checked: false,
        auto_clean: false,
        kind: CategoryKind::Special(SpecialKind::RestorePoints),
    },
];

/// Looks up a category by id.
pub fn find(id: &str) -> Option<&'static CategoryDef> {
    CATEGORIES.iter().find(|category| category.id == id)
}

/// User-level categories (no elevation required).
pub fn user_categories() -> impl Iterator<Item = &'static CategoryDef> {
    CATEGORIES
        .iter()
        .filter(|category| category.group == CategoryGroup::User)
}

/// System and advanced categories (elevated helper only).
pub fn elevated_categories() -> impl Iterator<Item = &'static CategoryDef> {
    CATEGORIES
        .iter()
        .filter(|category| category.group.requires_admin())
}

/// Default set of categories cleaned by the scheduled auto-clean when the user has not changed
/// it: every user-level category except the Recycle Bin.
pub fn default_auto_clean_ids() -> Vec<&'static str> {
    user_categories()
        .filter(|category| category.auto_clean)
        .map(|category| category.id)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn ids_are_unique_snake_case() {
        let mut seen = HashSet::new();
        for category in CATEGORIES {
            assert!(seen.insert(category.id), "duplicate id {}", category.id);
            assert!(
                category
                    .id
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c == '_'),
                "not snake_case: {}",
                category.id
            );
        }
    }

    #[test]
    fn groups_are_ordered_user_system_advanced() {
        let order = |group: CategoryGroup| match group {
            CategoryGroup::User => 0,
            CategoryGroup::System => 1,
            CategoryGroup::Advanced => 2,
        };
        let mut last = 0;
        for category in CATEGORIES {
            let current = order(category.group);
            assert!(current >= last, "{} is out of group order", category.id);
            last = current;
        }
    }

    #[test]
    fn flags_are_consistent() {
        for category in CATEGORIES {
            if category.group == CategoryGroup::Advanced {
                assert!(!category.default_checked, "{}", category.id);
                assert!(!category.auto_clean, "{}", category.id);
            }
            if category.auto_clean {
                assert_eq!(category.group, CategoryGroup::User, "{}", category.id);
                assert!(category.default_checked, "{}", category.id);
            }
        }
        let auto = default_auto_clean_ids();
        assert!(auto.contains(&"user_temp"));
        assert!(auto.contains(&"browser_cache"));
        assert!(!auto.contains(&"recycle_bin"));
    }

    #[test]
    fn find_returns_registered_categories() {
        assert_eq!(find("windows_temp").unwrap().group, CategoryGroup::System);
        assert!(find("nope").is_none());
    }
}
