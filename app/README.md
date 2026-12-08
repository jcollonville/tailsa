# Tailsa mobile apps

One folder per platform. Each one is a thin shell around the Tailsa web app (`web/`): no UI code of
its own, so a web release updates every platform without a store release.

| Folder | Platform | Status | CI |
| --- | --- | --- | --- |
| `android/` | Android, Trusted Web Activity (`fr.b612.tailsa`) | in use | `.github/workflows/android.yml`, paths `app/android/**` |
| `ios/` | iOS | not started | none yet: add its own workflow with paths `app/ios/**` |

Shared, outside this folder:

- the web app and its manifest, name, colours and icons: `web/public/manifest.webmanifest`,
  `web/public/icons/` (`web/scripts/make-icons.py` also writes the Android launcher icons);
- the app identity the server publishes for deep links: `server/src/twa.rs` serves
  `/.well-known/assetlinks.json` (Android) from `PACKAGE` and `FINGERPRINTS`; a server test checks them
  against `android/twa-manifest.json`. An iOS app would add `apple-app-site-association` there the same way;
- the deployed origin (`https://<TESLA_DOMAIN>/`): every platform opens the same URL.

A platform keeps its own build files, signing material (never in the repository) and workflow, so adding
`ios/` touches neither `android/` nor its CI.

Android details, signing and key rotation: [android/README.md](android/README.md).
