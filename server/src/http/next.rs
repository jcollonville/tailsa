// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! `?next=` after the console sign-in: only Tailsa paths on this origin.

const MAX_LEN: usize = 512;

/// The redirect target when `raw` is a plain path under `/app`, else `None`.
///
/// Accepted: `/app`, `/app/…` made of unreserved path characters, with an
/// optional query of unreserved characters, `=`, `&` and `%`-escapes. Refused:
/// anything else, including `//`, `\`, `..` segments, fragments, schemes and
/// control characters, so the value can never leave the origin.
pub(crate) fn safe_next(raw: &str) -> Option<&str> {
    if raw.is_empty() || raw.len() > MAX_LEN {
        return None;
    }
    let (path, query) = match raw.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (raw, None),
    };
    if path != "/app" && !path.starts_with("/app/") {
        return None;
    }
    if path.contains("//")
        || path
            .split('/')
            .any(|segment| segment == ".." || segment == ".")
    {
        return None;
    }
    let path_ok = path.bytes().all(|byte| {
        byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_' | b'.' | b'~')
    });
    let query_ok = query.is_none_or(|query| {
        query.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'=' | b'&' | b'%')
        })
    });
    (path_ok && query_ok).then_some(raw)
}

#[cfg(test)]
mod tests {
    use super::safe_next;

    #[test]
    fn accepts_tailsa_paths() {
        for ok in [
            "/app",
            "/app/",
            "/app/v/2/drives",
            "/app/v/2/drives?page=2&from=2026-11-01",
            "/app/v/2/stats?period=year",
        ] {
            assert_eq!(safe_next(ok), Some(ok), "{ok}");
        }
    }

    #[test]
    fn refuses_everything_else() {
        for bad in [
            "",
            "/",
            "/v/2",
            "/apps",
            "/application",
            "//evil.example/app/",
            "/app//evil.example",
            "https://evil.example/app/",
            "/app/../security",
            "/app/./x",
            "/app\\..\\security",
            "/app/%2e%2e/security",
            "/app/x#frag",
            "/app/x\r\nSet-Cookie: a=b",
            "/app/x?next=https://evil.example",
            "/app/ü",
            "javascript:alert(1)",
        ] {
            assert_eq!(safe_next(bad), None, "{bad:?}");
        }
        assert_eq!(safe_next(&format!("/app/{}", "a".repeat(600))), None);
    }
}
