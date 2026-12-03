// SPDX-License-Identifier: AGPL-3.0-only

//! Tailsa is the interface. When the image carries its build, the console pages
//! that Tailsa replaces answer with a redirect to the same page under `/app`, keeping
//! the query (list filters, stats period). What Tailsa does not replace stays:
//! `/debug`, CSV exports, the car render, Tesla OAuth, the backup download and the
//! console's form posts. Without a Tailsa build nothing changes.

use axum::body::Body;
use axum::extract::State;
use axum::http::{Method, Request};
use axum::middleware::Next;
use axum::response::{IntoResponse, Redirect, Response};

use crate::app::AppState;

fn id(segment: &str) -> Option<&str> {
    (!segment.is_empty() && segment.len() <= 18 && segment.bytes().all(|b| b.is_ascii_digit()))
        .then_some(segment)
}

/// Where a console GET should go in Tailsa, or `None` to serve it as before.
pub(crate) fn tailsa_target(path: &str, query: Option<&str>) -> Option<String> {
    let keep = |target: String| match query.filter(|q| !q.is_empty()) {
        Some(q) => format!("{target}?{q}"),
        None => target,
    };
    let parts: Vec<&str> = path.trim_end_matches('/').split('/').skip(1).collect();
    let target = match parts.as_slice() {
        [] => {
            // The console sign-in took `?next=/app/…`; Tailsa signs in on that page itself.
            let next = query
                .and_then(|q| url::form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "next"))
                .map(|(_, v)| v.into_owned());
            return Some(
                next.as_deref()
                    .and_then(super::next::safe_next)
                    .unwrap_or("/app/")
                    .to_owned(),
            );
        }
        ["connection" | "settings" | "system" | "security"] => format!("/app/{}", parts[0]),
        ["security", "setup"] => "/app/".to_owned(),
        ["v", v] => format!("/app/v/{}", id(v)?),
        ["v", v, "connection" | "stats"] => {
            return Some(keep(format!("/app/v/{}/{}", id(v)?, parts[2])));
        }
        ["v", v, list @ ("drives" | "charges")] => {
            return Some(keep(format!("/app/v/{}/{list}", id(v)?)));
        }
        ["v", v, "drives", "split-candidates"] => format!("/app/v/{}/drives/suspects", id(v)?),
        ["v", v, "charges", "new"] => format!("/app/v/{}/charges/new", id(v)?),
        ["v", v, list @ ("drives" | "charges"), n] => {
            format!("/app/v/{}/{list}/{}", id(v)?, id(n)?)
        }
        _ => return None,
    };
    Some(target)
}

/// Route layer on the console routes: redirect pages Tailsa replaces.
pub(crate) async fn prefer_tailsa(
    State(app): State<AppState>,
    request: Request<Body>,
    next: Next,
) -> Response {
    if matches!(*request.method(), Method::GET | Method::HEAD)
        && app.inner.web.is_available()
        && let Some(target) = tailsa_target(request.uri().path(), request.uri().query())
    {
        return Redirect::to(&target).into_response();
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::tailsa_target;

    #[test]
    fn console_pages_map_to_tailsa() {
        let cases = [
            ("/", None, Some("/app/")),
            (
                "/",
                Some("next=%2Fapp%2Fv%2F2%2Fstats"),
                Some("/app/v/2/stats"),
            ),
            ("/", Some("next=https%3A%2F%2Fevil.example"), Some("/app/")),
            ("/settings", None, Some("/app/settings")),
            ("/security", None, Some("/app/security")),
            ("/security/setup", None, Some("/app/")),
            ("/connection", None, Some("/app/connection")),
            ("/v/3", None, Some("/app/v/3")),
            (
                "/v/3/drives",
                Some("from=2026-11-01&sort=distance"),
                Some("/app/v/3/drives?from=2026-11-01&sort=distance"),
            ),
            ("/v/3/drives/41", None, Some("/app/v/3/drives/41")),
            (
                "/v/3/drives/split-candidates",
                None,
                Some("/app/v/3/drives/suspects"),
            ),
            ("/v/3/charges/new", None, Some("/app/v/3/charges/new")),
            (
                "/v/3/stats",
                Some("period=year"),
                Some("/app/v/3/stats?period=year"),
            ),
            ("/v/3/connection", None, Some("/app/v/3/connection")),
        ];
        for (path, query, want) in cases {
            assert_eq!(tailsa_target(path, query).as_deref(), want, "{path}");
        }
    }

    #[test]
    fn what_tailsa_does_not_replace_is_left_alone() {
        for path in [
            "/debug",
            "/v/3/drives.csv",
            "/v/3/stats.csv",
            "/v/3/car.png",
            "/auth/login",
            "/auth/callback",
            "/system/backup",
            "/v/x",
            "/v/3/drives/abc",
            "/static/ui.css",
        ] {
            assert_eq!(tailsa_target(path, None), None, "{path}");
        }
    }
}
