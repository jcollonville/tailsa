// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Digital Asset Links for the Tailsa Android app (Trusted Web Activity).
//!
//! Android opens `/app` full screen, without the browser bar, only when this
//! origin serves `/.well-known/assetlinks.json` naming the app package and the
//! SHA-256 fingerprint of the certificate that signed it. The fingerprints come
//! from `TWA_SHA256_FINGERPRINTS` (comma-separated, `AA:BB:…`, 32 bytes each);
//! without any, the file is not served (404) and the app keeps the browser bar.

use crate::error::AppError;

/// Android package of the Tailsa app (`android/twa-manifest.json` in tailsa-app).
pub(crate) const PACKAGE: &str = "fr.b612.tailsa";

/// At most this many signing certificates (current key plus a few during rotation).
const MAX_FINGERPRINTS: usize = 4;

/// SHA-256 certificate fingerprint, normalised to upper-case `AA:BB:…` (32 bytes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Fingerprint(String);

impl Fingerprint {
    fn parse(text: &str) -> Option<Self> {
        let pairs: Vec<&str> = text.split(':').collect();
        let valid = pairs.len() == 32
            && pairs
                .iter()
                .all(|pair| pair.len() == 2 && pair.bytes().all(|byte| byte.is_ascii_hexdigit()));
        valid.then(|| Self(text.to_ascii_uppercase()))
    }
}

/// Parses `TWA_SHA256_FINGERPRINTS`. Empty or absent gives no fingerprint; any
/// malformed entry is an error, so a typo is refused at startup rather than served.
pub(crate) fn parse_fingerprints(value: Option<&str>) -> Result<Vec<Fingerprint>, AppError> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(Vec::new());
    };
    let mut fingerprints = Vec::new();
    for (index, entry) in value.split(',').map(str::trim).enumerate() {
        let fingerprint = Fingerprint::parse(entry).ok_or_else(|| {
            AppError::message(format!(
                "TWA_SHA256_FINGERPRINTS: entry {} is not a SHA-256 fingerprint (32 hex bytes as AA:BB:…)",
                index + 1
            ))
        })?;
        if !fingerprints.contains(&fingerprint) {
            fingerprints.push(fingerprint);
        }
    }
    if fingerprints.len() > MAX_FINGERPRINTS {
        return Err(AppError::message(format!(
            "TWA_SHA256_FINGERPRINTS: at most {MAX_FINGERPRINTS} fingerprints"
        )));
    }
    Ok(fingerprints)
}

/// The `assetlinks.json` document, or `None` when no fingerprint is configured.
pub(crate) fn assetlinks(fingerprints: &[Fingerprint]) -> Option<serde_json::Value> {
    if fingerprints.is_empty() {
        return None;
    }
    let fingerprints: Vec<&str> = fingerprints.iter().map(|item| item.0.as_str()).collect();
    Some(serde_json::json!([{
        "relation": ["delegate_permission/common.handle_all_urls"],
        "target": {
            "namespace": "android_app",
            "package_name": PACKAGE,
            "sha256_cert_fingerprints": fingerprints,
        },
    }]))
}

#[cfg(test)]
mod tests {
    use super::{assetlinks, parse_fingerprints};

    const A: &str = "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";
    const B: &str = "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99";

    #[test]
    fn nothing_configured_serves_nothing() {
        assert_eq!(parse_fingerprints(None).unwrap(), Vec::new());
        assert_eq!(parse_fingerprints(Some("  ")).unwrap(), Vec::new());
        assert!(assetlinks(&[]).is_none());
    }

    #[test]
    fn accepts_upper_and_lower_case_and_normalises() {
        let parsed = parse_fingerprints(Some(&format!("{A} , {B},{A}"))).unwrap();
        assert_eq!(parsed.len(), 2);
        let doc = assetlinks(&parsed).unwrap();
        assert_eq!(
            doc[0]["relation"][0],
            "delegate_permission/common.handle_all_urls"
        );
        assert_eq!(doc[0]["target"]["namespace"], "android_app");
        assert_eq!(doc[0]["target"]["package_name"], "fr.b612.tailsa");
        assert_eq!(doc[0]["target"]["sha256_cert_fingerprints"][0], A);
        assert_eq!(
            doc[0]["target"]["sha256_cert_fingerprints"][1],
            B.to_ascii_uppercase()
        );
    }

    #[test]
    fn refuses_anything_else() {
        let short = &A[..A.len() - 3];
        let sha1 = "DA:39:A3:EE:5E:6B:4B:0D:32:55:BF:EF:95:60:18:90:AF:D8:07:09";
        let no_colons = A.replace(':', "");
        let bad_hex = A.replacen("14", "1G", 1);
        let injected = format!("{A}\"],\"x\":[\"");
        let empty_entry = format!("{A},,{A}");
        for bad in [
            short,
            sha1,
            &no_colons,
            &bad_hex,
            &injected,
            &empty_entry,
            "12:34",
        ] {
            let err = parse_fingerprints(Some(bad)).unwrap_err().to_string();
            assert!(err.contains("not a SHA-256 fingerprint"), "{bad}: {err}");
            assert!(!err.contains(bad), "the value is not echoed");
        }
        let many = [
            A,
            B,
            &A.replacen("14", "15", 1),
            &A.replacen("14", "16", 1),
            &A.replacen("14", "17", 1),
        ]
        .join(",");
        assert!(parse_fingerprints(Some(&many)).is_err());
    }
}
