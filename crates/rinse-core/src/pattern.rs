//! Expands path patterns used by cleanup categories: `%VAR%` environment references and `*` / `?`
//! wildcards inside a single path segment. Patterns are absolute drive-letter paths
//! (`C:\...` after expansion).

use std::path::PathBuf;

/// Expands `%VAR%` references using `env`. Returns `None` when a referenced variable is unset,
/// empty, or the pattern has an unbalanced `%`.
pub fn expand_env(pattern: &str, env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let mut out = String::new();
    let mut rest = pattern;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let end = after.find('%')?;
        let name = &after[..end];
        if name.is_empty() {
            return None;
        }
        let value = env(name)?;
        if value.is_empty() {
            return None;
        }
        out.push_str(&value);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Some(out)
}

/// Case-insensitive wildcard match for one path segment (`*` = any sequence, `?` = one character).
pub fn segment_matches(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.to_lowercase().chars().collect();
    let name: Vec<char> = name.to_lowercase().chars().collect();
    let (mut pi, mut ni) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut mark = 0usize;
    while ni < name.len() {
        if pi < pattern.len() && (pattern[pi] == '?' || pattern[pi] == name[ni]) {
            pi += 1;
            ni += 1;
        } else if pi < pattern.len() && pattern[pi] == '*' {
            star = Some(pi);
            mark = ni;
            pi += 1;
        } else if let Some(star_index) = star {
            pi = star_index + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    while pi < pattern.len() && pattern[pi] == '*' {
        pi += 1;
    }
    pi == pattern.len()
}

fn is_drive_root(part: &str) -> bool {
    let bytes = part.as_bytes();
    bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Resolves a pattern to the existing paths it matches (sorted, deterministic).
pub fn resolve_pattern(pattern: &str, env: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let Some(expanded) = expand_env(pattern, env) else {
        return Vec::new();
    };
    let expanded = expanded.replace('/', "\\");
    let mut parts = expanded.split('\\').filter(|part| !part.is_empty());
    let Some(root) = parts.next() else {
        return Vec::new();
    };
    if !is_drive_root(root) {
        return Vec::new();
    }
    let mut current = vec![PathBuf::from(format!("{root}\\"))];
    for segment in parts {
        let mut next = Vec::new();
        let wildcard = segment.contains('*') || segment.contains('?');
        for base in &current {
            if wildcard {
                let Ok(entries) = std::fs::read_dir(base) else {
                    continue;
                };
                let mut names: Vec<_> = entries.flatten().map(|entry| entry.file_name()).collect();
                names.sort();
                for name in names {
                    let Some(name_str) = name.to_str() else {
                        continue;
                    };
                    if segment_matches(segment, name_str) {
                        next.push(base.join(&name));
                    }
                }
            } else {
                let candidate = base.join(segment);
                if candidate.exists() {
                    next.push(candidate);
                }
            }
        }
        current = next;
        if current.is_empty() {
            break;
        }
    }
    current
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_of<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |name: &str| {
            pairs
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| (*value).to_string())
        }
    }

    #[test]
    fn expands_environment_variables_case_insensitively() {
        let env = env_of(&[("SystemRoot", r"C:\Windows"), ("TEMP", r"C:\Temp")]);
        assert_eq!(
            expand_env(r"%SystemRoot%\SoftwareDistribution\Download", &env).as_deref(),
            Some(r"C:\Windows\SoftwareDistribution\Download")
        );
        assert_eq!(expand_env("%temp%", &env).as_deref(), Some(r"C:\Temp"));
        assert_eq!(expand_env(r"C:\plain", &env).as_deref(), Some(r"C:\plain"));
    }

    #[test]
    fn unresolved_or_malformed_patterns_yield_none() {
        let env = env_of(&[("TEMP", r"C:\Temp")]);
        assert_eq!(expand_env(r"%MISSING%\x", &env), None);
        assert_eq!(expand_env("%TEMP", &env), None);
        assert_eq!(expand_env("%%\\x", &env), None);
    }

    #[test]
    fn matches_wildcards_case_insensitively() {
        assert!(segment_matches("*", "Default"));
        assert!(segment_matches("*", "Profile 1"));
        assert!(segment_matches("Opera *", "Opera Stable"));
        assert!(segment_matches("Opera *", "opera gx stable"));
        assert!(segment_matches("discord*", "discord"));
        assert!(segment_matches("discord*", "discordptb"));
        assert!(!segment_matches("Opera *", "Opera"));
        assert!(!segment_matches("discord*", "slack"));
        assert!(segment_matches("a?c", "ABC"));
        assert!(!segment_matches("a?c", "ac"));
        assert!(!segment_matches("Cache", "Code Cache"));
    }

    #[test]
    fn resolves_literal_and_wildcard_segments() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("User Data");
        std::fs::create_dir_all(root.join("Default").join("Cache")).unwrap();
        std::fs::create_dir_all(root.join("Profile 1").join("Cache")).unwrap();
        std::fs::create_dir_all(root.join("ShaderCache")).unwrap();

        let root_str = base.path().to_string_lossy().to_string();
        let pairs = [("BASE", root_str.as_str())];
        let env = env_of(&pairs);

        let caches = resolve_pattern(r"%BASE%\User Data\*\Cache", &env);
        let names: Vec<String> = caches
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["Cache", "Cache"]);
        assert!(caches
            .iter()
            .any(|path| path.starts_with(root.join("Default"))));
        assert!(caches
            .iter()
            .any(|path| path.starts_with(root.join("Profile 1"))));

        let shared = resolve_pattern(r"%BASE%\User Data\ShaderCache", &env);
        assert_eq!(shared, vec![root.join("ShaderCache")]);

        assert!(resolve_pattern(r"%BASE%\User Data\*\Missing", &env).is_empty());
        assert!(resolve_pattern(r"relative\path", &env).is_empty());
        assert!(resolve_pattern(r"%NOPE%\x", &env).is_empty());
    }

    #[test]
    fn trailing_separators_in_variables_are_tolerated() {
        let base = tempfile::tempdir().unwrap();
        let temp = base.path().join("Temp");
        std::fs::create_dir_all(&temp).unwrap();
        let mut value = temp.to_string_lossy().to_string();
        value.push('\\');
        let pairs = [("TEMP", value.as_str())];
        let env = env_of(&pairs);
        assert_eq!(resolve_pattern("%TEMP%", &env), vec![temp]);
    }
}
