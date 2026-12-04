// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Tailsa, the Lit web app: the interface, served at the root.
//!
//! The server image copies the `tailsa-web` build pinned in `web.lock` to
//! `TAILSA_WEB_DIR` (default `/usr/share/tailsa/web`). The directory is read
//! once at startup into memory: only regular files with plain names are kept,
//! symlinks are skipped, and sizes are capped, so a request path can only
//! select one of those files and never touches the file system. Unknown
//! extension-less paths fall back to `index.html` for client-side routing.
//! The usual security headers apply (no inline script or style, explicit
//! WebSocket origin). The old `/app/…` addresses redirect to `/…`.

use std::collections::HashMap;
use std::path::Path;

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::get;
use serde::Deserialize;

use super::contract::WebBuildJson;
use crate::app::AppState;

const MAX_FILES: usize = 1_000;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DEPTH: usize = 6;

pub(crate) struct WebFile {
    bytes: axum::body::Bytes,
    content_type: &'static str,
}

/// The Tailsa build held in memory. Empty when the image has none.
#[derive(Default)]
pub(crate) struct WebBundle {
    files: HashMap<String, WebFile>,
    build: Option<WebBuildJson>,
}

#[derive(Deserialize)]
struct VersionFile {
    name: String,
    version: String,
    revision: String,
    api: u32,
}

impl WebBundle {
    pub(crate) fn load(dir: &Path) -> Self {
        let mut bundle = Self::default();
        let mut total = 0_u64;
        if let Err(reason) = bundle.walk(dir, "", 0, &mut total) {
            tracing::warn!(dir = %dir.display(), reason, "Tailsa web build ignored");
            return Self::default();
        }
        if bundle.files.is_empty() {
            tracing::info!(dir = %dir.display(), "no Tailsa web build; the web app is disabled");
            return bundle;
        }
        if !bundle.files.contains_key("index.html") {
            tracing::warn!(dir = %dir.display(), "Tailsa web build has no index.html; ignored");
            return Self::default();
        }
        bundle.build = bundle
            .files
            .get("version.json")
            .and_then(|file| serde_json::from_slice::<VersionFile>(&file.bytes).ok())
            .filter(|version| version.name == "tailsa-web")
            .map(|version| WebBuildJson {
                version: version.version,
                revision: version.revision,
                api: version.api,
            });
        if let Some(build) = &bundle.build
            && build.api != super::contract::API_VERSION
        {
            tracing::warn!(
                web_api = build.api,
                server_api = super::contract::API_VERSION,
                "Tailsa web build expects another API version; it will refuse to start"
            );
        }
        tracing::info!(
            files = bundle.files.len(),
            bytes = total,
            revision = bundle
                .build
                .as_ref()
                .map_or("unknown", |build| build.revision.as_str()),
            "Tailsa web build loaded"
        );
        bundle
    }

    fn walk(
        &mut self,
        dir: &Path,
        prefix: &str,
        depth: usize,
        total: &mut u64,
    ) -> Result<(), &'static str> {
        if depth > MAX_DEPTH {
            return Err("too deep");
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return Ok(());
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !plain_name(&name) {
                continue;
            }
            let relative = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            if kind.is_dir() {
                self.walk(&entry.path(), &relative, depth + 1, total)?;
            } else if kind.is_file() {
                let size = entry.metadata().map_or(u64::MAX, |meta| meta.len());
                if size > MAX_FILE_BYTES {
                    return Err("file too large");
                }
                *total = total.saturating_add(size);
                if *total > MAX_TOTAL_BYTES || self.files.len() >= MAX_FILES {
                    return Err("build too large");
                }
                let Some(content_type) = content_type(&relative) else {
                    continue;
                };
                let Ok(bytes) = std::fs::read(entry.path()) else {
                    continue;
                };
                self.files.insert(
                    relative,
                    WebFile {
                        bytes: bytes.into(),
                        content_type,
                    },
                );
            }
        }
        Ok(())
    }

    pub(crate) fn build(&self) -> Option<WebBuildJson> {
        self.build.clone()
    }

    pub(crate) fn file(&self, path: &str) -> Option<&WebFile> {
        self.files.get(path)
    }
}

/// Letters, digits, `.`, `-` and `_`, not starting with a dot.
fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
}

fn content_type(path: &str) -> Option<&'static str> {
    let extension = path.rsplit_once('.').map(|(_, ext)| ext)?;
    Some(match extension {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        _ => return None,
    })
}

/// The old `/app` prefix: Tailsa now lives at the root.
pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/app", get(old_prefix))
        .route("/app/", get(old_prefix))
        .route("/app/{*path}", get(old_prefix))
}

/// Replaces the service worker browsers installed under `/app/`: it unregisters itself, so
/// the old cached `/app/` shell stops answering and `/sw.js` takes over at the root.
const RETIRED_WORKER: &str = "self.addEventListener('install', () => self.skipWaiting());\n\
self.addEventListener('activate', (event) => event.waitUntil(self.registration.unregister()));\n";

/// `/app/…` → `/…`, query kept, for bookmarks and installed apps.
async fn old_prefix(uri: axum::http::Uri) -> Response {
    if uri.path() == "/app/sw.js" {
        return (
            [
                (
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/javascript; charset=utf-8"),
                ),
                (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
            ],
            RETIRED_WORKER,
        )
            .into_response();
    }
    let rest = uri.path().strip_prefix("/app").unwrap_or("");
    let path = if rest.is_empty() { "/" } else { rest };
    let target = match uri.query() {
        Some(query) => format!("{path}?{query}"),
        None => path.to_owned(),
    };
    Redirect::permanent(&target).into_response()
}

/// Every other GET outside `/api`: a Tailsa file, or `index.html` for its client routes.
pub(super) async fn fallback(
    State(app): State<AppState>,
    method: axum::http::Method,
    uri: axum::http::Uri,
    headers: axum::http::HeaderMap,
) -> Response {
    let path = uri.path();
    if !matches!(method, axum::http::Method::GET | axum::http::Method::HEAD)
        || path.starts_with("/api/")
        || path == "/api"
    {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    respond(
        &app.inner.web,
        path,
        crate::lang::Lang::from_headers(&headers),
    )
}

pub(super) fn respond(web: &WebBundle, path: &str, lang: crate::lang::Lang) -> Response {
    let path = path.trim_start_matches('/');
    if let Some(file) = web.file(path).filter(|_| !path.is_empty()) {
        let cache = if path.starts_with("assets/") {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        return serve(file, cache);
    }
    let last = path.rsplit('/').next().unwrap_or("");
    if last.contains('.') {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    match web.file("index.html") {
        Some(index) => serve(index, "no-cache"),
        None => missing(lang),
    }
}

fn serve(file: &WebFile, cache: &'static str) -> Response {
    (
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(file.content_type),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
        ],
        file.bytes.clone(),
    )
        .into_response()
}

fn missing(lang: crate::lang::Lang) -> Response {
    let (title, text) = (
        lang.pick("Tailsa is not installed", "Tailsa n'est pas installé"),
        lang.pick(
            "This server image was built without the Tailsa web app. The API stays available under",
            "Cette image du serveur a été construite sans l'interface Tailsa. L'API reste disponible sous",
        ),
    );
    (
        StatusCode::NOT_FOUND,
        Html(format!(
            "<!doctype html><html lang=\"{code}\"><meta charset=\"utf-8\"><title>Tailsa</title>\
             <h1>{title}</h1><p>{text} <code>/api/v1</code>.</p></html>",
            code = lang.code(),
        )),
    )
        .into_response()
}
#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::{WebBundle, respond};
    use crate::http::contract::WebBuildJson;

    fn bundle_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tailsa-web-{}",
            crate::crypto::random_token().unwrap()
        ));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::create_dir_all(dir.join("icons")).unwrap();
        std::fs::write(
            dir.join("index.html"),
            "<!doctype html><title>Tailsa</title>",
        )
        .unwrap();
        std::fs::write(dir.join("assets/index-abc.js"), "export {};").unwrap();
        std::fs::write(dir.join("assets/index-abc.css"), ":root{}").unwrap();
        std::fs::write(dir.join("icons/icon-192.png"), [0x89, b'P', b'N', b'G']).unwrap();
        std::fs::write(dir.join("manifest.webmanifest"), "{}").unwrap();
        std::fs::write(
            dir.join("version.json"),
            r#"{"name":"tailsa-web","version":"0.1.0","revision":"0123abc","api":1}"#,
        )
        .unwrap();
        dir
    }

    async fn body(response: axum::response::Response) -> String {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    fn header_of(response: &axum::response::Response, name: header::HeaderName) -> &str {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
    }

    #[tokio::test]
    async fn index_is_served_without_caching() {
        let web = WebBundle::load(&bundle_dir());
        let response = respond(&web, "", crate::lang::Lang::En);
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            header_of(&response, header::CONTENT_TYPE),
            "text/html; charset=utf-8"
        );
        assert_eq!(header_of(&response, header::CACHE_CONTROL), "no-cache");
        assert!(body(response).await.contains("<title>Tailsa</title>"));
    }

    #[tokio::test]
    async fn hashed_assets_are_immutable_with_their_type() {
        let web = WebBundle::load(&bundle_dir());
        let js = respond(&web, "assets/index-abc.js", crate::lang::Lang::En);
        assert_eq!(js.status(), StatusCode::OK);
        assert_eq!(
            header_of(&js, header::CONTENT_TYPE),
            "text/javascript; charset=utf-8"
        );
        assert_eq!(
            header_of(&js, header::CACHE_CONTROL),
            "public, max-age=31536000, immutable"
        );
        let css = respond(&web, "assets/index-abc.css", crate::lang::Lang::En);
        assert_eq!(
            header_of(&css, header::CONTENT_TYPE),
            "text/css; charset=utf-8"
        );
        let manifest = respond(&web, "manifest.webmanifest", crate::lang::Lang::En);
        assert_eq!(
            header_of(&manifest, header::CONTENT_TYPE),
            "application/manifest+json"
        );
        assert_eq!(header_of(&manifest, header::CACHE_CONTROL), "no-cache");
        let png = respond(&web, "icons/icon-192.png", crate::lang::Lang::En);
        assert_eq!(header_of(&png, header::CONTENT_TYPE), "image/png");
    }

    #[tokio::test]
    async fn client_routes_fall_back_to_the_index() {
        let web = WebBundle::load(&bundle_dir());
        let response = respond(&web, "v/3/drives/12", crate::lang::Lang::En);
        assert_eq!(response.status(), StatusCode::OK);
        assert!(body(response).await.contains("Tailsa"));
    }

    #[tokio::test]
    async fn a_missing_file_with_an_extension_is_404() {
        let web = WebBundle::load(&bundle_dir());
        assert_eq!(
            respond(&web, "assets/missing.js", crate::lang::Lang::En).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            respond(&web, "icons/none.png", crate::lang::Lang::En).status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn paths_outside_the_bundle_are_never_read() {
        let dir = bundle_dir();
        std::fs::write(dir.parent().unwrap().join("secret.txt"), "secret").unwrap();
        let web = WebBundle::load(&dir);
        for path in [
            "../secret.txt",
            "..%2Fsecret.txt",
            "assets/../../secret.txt",
            "/etc/passwd",
        ] {
            let response = respond(&web, path, crate::lang::Lang::En);
            let text = body(response).await;
            assert!(
                !text.contains("secret") && !text.contains("root:"),
                "{path}"
            );
        }
    }

    #[test]
    fn symlinks_are_not_followed() {
        let dir = bundle_dir();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hostname", dir.join("assets/link.js")).unwrap();
            let web = WebBundle::load(&dir);
            assert!(web.file("assets/link.js").is_none());
        }
    }

    #[test]
    fn version_json_describes_the_build() {
        let web = WebBundle::load(&bundle_dir());
        assert_eq!(
            web.build(),
            Some(WebBuildJson {
                version: "0.1.0".to_owned(),
                revision: "0123abc".to_owned(),
                api: 1,
            })
        );
    }

    #[test]
    fn a_missing_directory_gives_an_empty_bundle() {
        let web = WebBundle::load(Path::new("/nonexistent/tailsa"));
        assert!(web.build().is_none());
        assert!(web.file("index.html").is_none());
    }

    #[tokio::test]
    async fn without_a_bundle_the_root_explains_itself_under_the_usual_headers() {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://localhost/unused")
            .unwrap();
        let state = crate::app::test_state(pool).await;
        let api = crate::http::router(state.clone())
            .oneshot(
                Request::builder()
                    .uri("/api/v1/nothing")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api.status(), StatusCode::NOT_FOUND);
        assert!(
            !body(api).await.contains("Tailsa"),
            "the API never answers with the app"
        );
        let response = crate::http::router(state)
            .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert!(
            header_of(
                &response,
                header::HeaderName::from_static("content-security-policy")
            )
            .contains("frame-ancestors 'none'")
        );
        assert!(body(response).await.contains("Tailsa is not installed"));
    }

    #[test]
    fn web_lock_is_empty_or_a_pinned_tailsa_web_digest() {
        let text = include_str!("../../../web.lock");
        let pins: Vec<&str> = text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .collect();
        assert!(pins.len() <= 1, "web.lock holds at most one image");
        if let Some(pin) = pins.first() {
            let digest = pin
                .strip_prefix("ghcr.io/jcollonville/tailsa-web@sha256:")
                .expect("web.lock pins ghcr.io/jcollonville/tailsa-web by digest");
            assert!(
                digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit()),
                "{pin}"
            );
        }
    }
}
