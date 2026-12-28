//! User exclusions: absolute local paths that Rinse never measures, deletes or offers for
//! deletion. Exclusions are folder paths; everything under an excluded folder is excluded too.
//! Inputs are normalized once (`C:/Temp/` → `c:\temp`) and compared case-insensitively.

use std::path::Path;

// Characters that are not valid in Windows file names (or are treated as wildcards). `%` is a
// legal file-name character and is allowed: exclusions are literal paths, not patterns.
const WILDCARDS: [char; 3] = ['*', '?', '"'];

/// Normalizes an absolute local path (`X:\...`) for case-insensitive prefix comparisons.
/// Returns `None` for relative paths, UNC paths, patterns and other invalid input.
/// A drive root normalizes to `x:`.
pub fn normalize_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| WILDCARDS.contains(&c)) {
        return None;
    }
    let replaced = trimmed.replace('/', "\\");
    let bytes = replaced.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return None;
    }
    let drive = replaced[..2].to_ascii_lowercase();
    let mut parts: Vec<String> = Vec::new();
    for part in replaced[3..].split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                // Never climb above the drive root.
                parts.pop();
            }
            other => parts.push(other.to_lowercase()),
        }
    }
    if parts.is_empty() {
        Some(drive)
    } else {
        Some(format!("{drive}\\{}", parts.join("\\")))
    }
}

/// Validates a user-supplied exclusion: an absolute local folder path that is not a drive root.
/// Returns the normalized form.
pub fn validate_exclusion(raw: &str) -> Option<String> {
    match normalize_path(raw) {
        Some(normalized) if normalized.len() > 2 => Some(normalized),
        _ => None,
    }
}

/// Normalizes a list of exclusions coming from the frontend, dropping invalid entries and
/// duplicates. Everything that reaches the scanner or the cleaner must go through this.
pub fn sanitize_exclusions(raw: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in raw {
        if let Some(normalized) = validate_exclusion(item) {
            if !out.contains(&normalized) {
                out.push(normalized);
            }
        }
    }
    out
}

/// True when the normalized path equals `normalized_dir` or lies inside it.
pub fn is_under(normalized_path: &str, normalized_dir: &str) -> bool {
    if normalized_path == normalized_dir {
        return true;
    }
    if normalized_dir.len() == 2 && normalized_dir.ends_with(':') {
        // Drive root ("c:") only covers "c:\..." — never "c:foo".
        let bytes = normalized_path.as_bytes();
        return normalized_path.len() > 2
            && normalized_path.starts_with(normalized_dir)
            && bytes[2] == b'\\';
    }
    normalized_path.len() > normalized_dir.len()
        && normalized_path.starts_with(normalized_dir)
        && normalized_path.as_bytes()[normalized_dir.len()] == b'\\'
}

/// True when `path` is excluded. `exclusions` must already be normalized (see
/// [`sanitize_exclusions`]).
pub fn is_excluded(path: &Path, exclusions: &[String]) -> bool {
    if exclusions.is_empty() {
        return false;
    }
    let Some(normalized) = normalize_path(&path.to_string_lossy()) else {
        return false;
    };
    exclusions
        .iter()
        .any(|exclusion| is_under(&normalized, exclusion))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_drive_paths() {
        assert_eq!(
            normalize_path(r"C:\Users\Me\AppData\Local\Temp\\"),
            Some(r"c:\users\me\appdata\local\temp".to_string())
        );
        assert_eq!(
            normalize_path("  \"C:/Temp/Keep/\" "),
            Some(r"c:\temp\keep".to_string())
        );
        assert_eq!(normalize_path(r"C:\"), Some("c:".to_string()));
        assert_eq!(
            normalize_path(r"C:\Temp\..\Windows\.\Logs"),
            Some(r"c:\windows\logs".to_string())
        );
        assert_eq!(
            normalize_path(r"C:\..\..\Temp"),
            Some(r"c:\temp".to_string())
        );
    }

    #[test]
    fn rejects_relative_unc_and_patterns() {
        assert_eq!(normalize_path(""), None);
        assert_eq!(normalize_path("Temp\\Keep"), None);
        assert_eq!(normalize_path(r"\\server\share\keep"), None);
        assert_eq!(normalize_path(r"C:\Temp\*"), None);
        assert_eq!(normalize_path(r"C:\Temp?"), None);
        assert_eq!(normalize_path(r"1:\Temp"), None);
        // `%` is a legal file-name character: a folder such as "100% done" normalizes normally.
        assert_eq!(
            normalize_path(r"C:\Users\me\100% done"),
            Some(r"c:\users\me\100% done".to_string())
        );
    }

    #[test]
    fn exclusions_must_not_be_drive_roots() {
        assert_eq!(validate_exclusion(r"C:\Temp").as_deref(), Some(r"c:\temp"));
        assert!(validate_exclusion(r"C:\").is_none());
        assert!(validate_exclusion("relative").is_none());
    }

    #[test]
    fn prefix_matching_respects_folder_boundaries() {
        assert!(is_under(r"c:\temp\keep", r"c:\temp\keep"));
        assert!(is_under(r"c:\temp\keep\a.txt", r"c:\temp\keep"));
        assert!(!is_under(r"c:\temp\keeper\a.txt", r"c:\temp\keep"));
        assert!(!is_under(r"c:\temp", r"c:\temp\keep"));
        // Drive roots match only paths on that drive.
        assert!(is_under(r"c:\temp", "c:"));
        assert!(is_under("c:", "c:"));
        assert!(!is_under(r"d:\temp", "c:"));
        assert!(!is_under("c:relative", "c:"));
    }

    #[test]
    fn is_excluded_works_on_paths_with_any_separators() {
        let exclusions = sanitize_exclusions(&[
            r"C:\Temp\Keep".to_string(),
            r"C:\Temp\Keep".to_string(),
            "../bad".to_string(),
            r"C:\".to_string(),
        ]);
        assert_eq!(exclusions, vec![r"c:\temp\keep".to_string()]);
        assert!(is_excluded(
            Path::new(r"C:\TEMP\keep\sub\file.bin"),
            &exclusions
        ));
        assert!(is_excluded(Path::new("C:/Temp/Keep"), &exclusions));
        assert!(!is_excluded(
            Path::new(r"C:\Temp\Keeper\file.bin"),
            &exclusions
        ));
        assert!(!is_excluded(Path::new(r"C:\Temp\file.bin"), &exclusions));
    }
}
