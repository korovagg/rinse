//! Allowlist of web hosts Rinse may open in the default browser (About links only).

/// Hosts allowed for `open_url`: the project repository and the developer website.
pub const ALLOWED_OPEN_HOSTS: &[&str] = &["github.com", "korowin.win"];

/// True when `host` equals one of the allowed hosts or is a subdomain of one.
pub fn host_allowed(host: &str, allowed: &[&str]) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    allowed.iter().any(|entry| {
        let entry = entry.to_ascii_lowercase();
        host == entry || host.ends_with(&format!(".{entry}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_exact_hosts_and_subdomains_only() {
        assert!(host_allowed("github.com", ALLOWED_OPEN_HOSTS));
        assert!(host_allowed("www.github.com", ALLOWED_OPEN_HOSTS));
        assert!(host_allowed("korowin.win", ALLOWED_OPEN_HOSTS));
        assert!(host_allowed("GitHub.com.", ALLOWED_OPEN_HOSTS));
        assert!(!host_allowed("evilgithub.com", ALLOWED_OPEN_HOSTS));
        assert!(!host_allowed("github.com.evil.example", ALLOWED_OPEN_HOSTS));
        assert!(!host_allowed("", ALLOWED_OPEN_HOSTS));
    }
}
