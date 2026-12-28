//! Decoding of console tool output (`powercfg`, `takeown`, `vssadmin`, …). Windows console tools
//! write redirected output in the OEM code page (e.g. CP866 on Russian Windows), sometimes UTF-16
//! with a BOM, and usually UTF-8 for pure ASCII text. We try UTF-8 first and fall back to the
//! system OEM code page.

/// Decodes bytes captured from a Windows console tool into a `String`.
pub fn decode_console_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return encoding_rs::UTF_16LE.decode(rest).0.into_owned();
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return encoding_rs::UTF_16BE.decode(rest).0.into_owned();
    }
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    decode_with_code_page(bytes, oem_code_page())
        .unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned())
}

#[cfg(windows)]
pub fn oem_code_page() -> u32 {
    // 437 (US OEM) is a safe fallback if the API call fails.
    use windows::Win32::Globalization::GetOEMCP;
    let cp = unsafe { GetOEMCP() };
    if cp == 0 {
        437
    } else {
        cp
    }
}

#[cfg(not(windows))]
pub fn oem_code_page() -> u32 {
    437
}

#[cfg(windows)]
pub fn decode_with_code_page(bytes: &[u8], code_page: u32) -> Option<String> {
    use windows::Win32::Globalization::{MultiByteToWideChar, MULTI_BYTE_TO_WIDE_CHAR_FLAGS};
    unsafe {
        let flags = MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0);
        let needed = MultiByteToWideChar(code_page, flags, bytes, None);
        if needed <= 0 {
            return None;
        }
        let mut buf = vec![0u16; needed as usize];
        let written = MultiByteToWideChar(code_page, flags, bytes, Some(&mut buf));
        if written <= 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..written as usize]))
    }
}

#[cfg(not(windows))]
pub fn decode_with_code_page(_bytes: &[u8], _code_page: u32) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_utf8_passes_through() {
        assert_eq!(decode_console_bytes(b"ok\n"), "ok\n");
    }

    #[test]
    fn utf16le_with_bom_is_decoded() {
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "Привет".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode_console_bytes(&bytes), "Привет");
    }

    #[test]
    fn empty_input_gives_empty_string() {
        assert_eq!(decode_console_bytes(&[]), "");
    }
}
