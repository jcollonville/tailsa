// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Digital Asset Links for the Tailsa Android app (Trusted Web Activity).
//!
//! Android opens `/app` full screen, without the browser bar, only when this
//! origin serves `/.well-known/assetlinks.json` naming the app package and the
//! SHA-256 fingerprint of the certificate that signed it. The fingerprint is
//! public (it is printed by `keytool -list -v` and readable in any APK), so it
//! lives here: a new signing key is a pull request, not a server setting.

/// Android package of the Tailsa app (`web/android/twa-manifest.json`).
pub(crate) const PACKAGE: &str = "fr.b612.tailsa";

/// SHA-256 fingerprints of the Tailsa signing certificates, upper-case `AA:BB:…`
/// (32 bytes). During a key rotation, list the old and the new one.
pub(crate) const FINGERPRINTS: &[&str] = &[
    "E6:C5:0B:97:E5:24:4F:EF:CB:1B:E5:78:E7:A5:E4:00:BD:80:70:C9:B6:DB:54:21:0D:92:FD:7E:45:53:0B:B8",
];

/// True for an upper-case SHA-256 fingerprint written as 32 `AA:` pairs (checked by the tests).
#[cfg(test)]
fn is_fingerprint(text: &str) -> bool {
    let pairs: Vec<&str> = text.split(':').collect();
    pairs.len() == 32
        && pairs.iter().all(|pair| {
            pair.len() == 2
                && pair
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'A'..=b'F').contains(&byte))
        })
}

/// The `assetlinks.json` document for [`PACKAGE`] and [`FINGERPRINTS`].
pub(crate) fn assetlinks() -> serde_json::Value {
    serde_json::json!([{
        "relation": ["delegate_permission/common.handle_all_urls"],
        "target": {
            "namespace": "android_app",
            "package_name": PACKAGE,
            "sha256_cert_fingerprints": FINGERPRINTS,
        },
    }])
}

#[cfg(test)]
mod tests {
    use super::{FINGERPRINTS, PACKAGE, assetlinks, is_fingerprint};

    const A: &str = "E6:C5:0B:97:E5:24:4F:EF:CB:1B:E5:78:E7:A5:E4:00:BD:80:70:C9:B6:DB:54:21:0D:92:FD:7E:45:53:0B:B8";

    #[test]
    fn every_listed_fingerprint_is_a_distinct_sha256() {
        assert_ne!(FINGERPRINTS, [] as [&str; 0]);
        for (index, fingerprint) in FINGERPRINTS.iter().enumerate() {
            assert!(is_fingerprint(fingerprint), "entry {}", index + 1);
            assert!(!FINGERPRINTS[..index].contains(fingerprint), "duplicate");
        }
    }

    #[test]
    fn the_format_check_refuses_anything_else() {
        assert!(is_fingerprint(A));
        let short = &A[..A.len() - 3];
        let sha1 = "DA:39:A3:EE:5E:6B:4B:0D:32:55:BF:EF:95:60:18:90:AF:D8:07:09";
        let lower = A.to_ascii_lowercase();
        let no_colons = A.replace(':', "");
        let bad_hex = A.replacen("E6", "G6", 1);
        let injected = format!("{A}\"],\"x\":[\"");
        let spaced = format!(" {A}");
        let long = format!("{A}:00");
        for bad in [
            short, sha1, &lower, &no_colons, &bad_hex, &injected, &spaced, &long, "",
        ] {
            assert!(!is_fingerprint(bad), "{bad}");
        }
    }

    /// The app and the server live in one repository: the package and the certificates
    /// the Android build is checked against must be the ones served here.
    #[test]
    fn matches_the_android_app_manifest() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../web/android/twa-manifest.json"
        );
        let text = std::fs::read_to_string(path).expect("web/android/twa-manifest.json");
        let manifest: serde_json::Value = serde_json::from_str(&text).expect("valid JSON");
        assert_eq!(manifest["packageId"], PACKAGE);
        let listed: Vec<&str> = manifest["fingerprints"]
            .as_array()
            .expect("fingerprints")
            .iter()
            .map(|entry| entry["value"].as_str().expect("fingerprint value"))
            .collect();
        assert_eq!(listed, FINGERPRINTS);
    }

    #[test]
    fn names_the_app_and_its_certificate() {
        let doc = assetlinks();
        assert_eq!(doc.as_array().map(Vec::len), Some(1));
        assert_eq!(
            doc[0]["relation"],
            serde_json::json!(["delegate_permission/common.handle_all_urls"])
        );
        assert_eq!(doc[0]["target"]["namespace"], "android_app");
        assert_eq!(doc[0]["target"]["package_name"], "fr.b612.tailsa");
        assert_eq!(
            doc[0]["target"]["sha256_cert_fingerprints"],
            serde_json::json!([A])
        );
    }
}
