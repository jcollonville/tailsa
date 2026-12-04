// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! `POST /api/v1/auth/refresh`: trade a remembered-device cookie for a new session.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use utoipa::ToSchema;

use super::{ApiError, ErrorBody, cookie};
use crate::app::AppState;
use crate::devices::{self, REFRESH_COOKIE, Refresh};

/// Header the Tailsa client sends on a refresh. A cross-site page cannot add a
/// custom header without a CORS preflight, which this server never grants, and
/// an HTML form cannot set one at all.
pub(crate) const REFRESH_MARKER: &str = "x-tailsa-refresh";

#[derive(Serialize, ToSchema)]
pub(crate) struct RefreshJson {
    /// Anti-CSRF token to send as `X-CSRF-Token` on state-changing requests.
    pub csrf: String,
}

/// Only a same-origin script of this server: explicit matching `Origin` (not
/// `null`), `Sec-Fetch-Site: same-origin` when the browser sends it, and the
/// app header. There is no session (that is the point), so the session CSRF
/// token cannot be required; these checks replace it, on top of the
/// `SameSite=Strict` refresh cookie.
fn refresh_allowed(headers: &HeaderMap, public_base: &str) -> bool {
    let marker = headers
        .get(REFRESH_MARKER)
        .and_then(|value| value.to_str().ok())
        == Some("1");
    let site_ok = headers
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok())
        .is_none_or(|site| site == "same-origin");
    marker && site_ok && crate::identity::websocket_origin_allowed(headers, public_base)
}

fn with_cookie(response: &mut Response, value: &str) {
    if let Ok(value) = HeaderValue::from_str(value) {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// Trade the remembered-device cookie for a new session.
///
/// The `__Secure-tl_refresh` cookie (HttpOnly, `Path=/api/v1/auth/refresh`) is
/// rotated on every use; reusing a replaced one revokes the device. Requires a
/// same-origin `Origin` and `X-Tailsa-Refresh: 1`.
#[utoipa::path(
    post,
    path = "/api/v1/auth/refresh",
    tag = "meta",
    security(()),
    params(("X-Tailsa-Refresh" = String, Header, description = "Must be `1`")),
    responses(
        (status = 200, description = "New session cookie (and rotated refresh cookie)", body = RefreshJson),
        (status = 401, description = "No valid remembered device; the cookie is cleared", body = ErrorBody),
        (status = 403, description = "Not a same-origin request from the app", body = ErrorBody)
    )
)]
pub(super) async fn refresh(State(app): State<AppState>, headers: HeaderMap) -> Response {
    if !refresh_allowed(&headers, &app.inner.config.public_base_url) {
        return no_store(ApiError::Forbidden.into_response());
    }
    let raw = cookie(&headers, REFRESH_COOKIE).unwrap_or("");
    let ip = crate::identity::client_ip(&headers);
    let outcome = match devices::refresh(
        &app.inner.db,
        raw,
        &ip,
        app.inner.config.totp_required,
    )
    .await
    {
        Ok(outcome) => outcome,
        Err(err) => {
            tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "device refresh failed");
            return no_store(ApiError::Internal.into_response());
        }
    };
    let (session_id, rotated) = match outcome {
        Refresh::Rotated { session_id, token } => (session_id, Some(token)),
        Refresh::Grace { session_id } => (session_id, None),
        Refresh::Rejected => {
            let mut response = ApiError::Unauthorized.into_response();
            with_cookie(&mut response, &devices::clear_cookie());
            return no_store(response);
        }
    };
    let Ok(csrf) = super::ui::ensure_csrf(&app, &headers) else {
        return no_store(ApiError::Internal.into_response());
    };
    let mut response = Json(RefreshJson { csrf: csrf.0 }).into_response();
    with_cookie(&mut response, &crate::identity::session_cookie(&session_id));
    if let Some(token) = rotated {
        with_cookie(&mut response, &token.cookie());
    }
    if let Some(csrf_cookie) = csrf.1 {
        response
            .headers_mut()
            .append(header::SET_COOKIE, csrf_cookie);
    }
    no_store(response)
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use axum::response::Response;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::app::AppState;
    use crate::crypto::sha256_hex;
    use crate::test_util::TestDb;

    const ORIGIN: &str = "http://127.0.0.1:4000";
    const AGENT: &str = "TailsaTest/1.0 (Android)";

    fn cookies_named(response: &Response, name: &str) -> Vec<String> {
        response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .filter(|text| text.starts_with(&format!("{name}=")))
            .map(str::to_owned)
            .collect()
    }

    fn cookie_value(response: &Response, name: &str) -> Option<String> {
        cookies_named(response, name).first().and_then(|text| {
            let pair = text.split(';').next()?;
            let value = pair.split_once('=')?.1.trim();
            (!value.is_empty()).then(|| value.to_owned())
        })
    }

    async fn send(state: &AppState, request: Request<Body>) -> Response {
        super::super::router(state.clone())
            .oneshot(request)
            .await
            .unwrap()
    }

    async fn body(response: Response) -> String {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    /// Admin with a finished setup and one recovery code per later sign-in.
    async fn ready_admin(state: &AppState, codes: &[&str]) {
        crate::identity::bootstrap(&state.inner.db, &state.inner.config)
            .await
            .unwrap();
        sqlx::query("UPDATE users SET must_change_password = false, totp_enabled = true")
            .execute(&state.inner.db)
            .await
            .unwrap();
        for code in codes {
            sqlx::query(
                "INSERT INTO recovery_codes (user_id, code_hash)
                 SELECT id, $1 FROM users WHERE username = 'admin'",
            )
            .bind(sha256_hex(code))
            .execute(&state.inner.db)
            .await
            .unwrap();
        }
    }

    async fn csrf(state: &AppState) -> String {
        let page = send(
            state,
            Request::builder()
                .uri("/api/v1/session")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        cookie_value(&page, "tl_csrf").expect("csrf cookie")
    }

    async fn sign_in(state: &AppState, csrf: &str, totp: &str, remember: bool) -> Response {
        let body = serde_json::json!({
            "username": "admin",
            "password": "test-password",
            "totp": totp,
            "remember": remember,
        });
        send(
            state,
            Request::builder()
                .method("POST")
                .uri("/api/v1/session")
                .header(header::COOKIE, format!("tl_csrf={csrf}"))
                .header("x-csrf-token", csrf)
                .header(header::USER_AGENT, AGENT)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
    }

    fn refresh_request(refresh: Option<&str>, origin: Option<&str>, marker: bool) -> Request<Body> {
        let mut builder = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/refresh")
            .header("sec-fetch-site", "same-origin");
        if let Some(origin) = origin {
            builder = builder.header(header::ORIGIN, origin);
        }
        if marker {
            builder = builder.header("x-tailsa-refresh", "1");
        }
        if let Some(token) = refresh {
            builder = builder.header(header::COOKIE, format!("__Secure-tl_refresh={token}"));
        }
        builder.body(Body::empty()).unwrap()
    }

    async fn remembered(state: &AppState) -> (String, String, String) {
        ready_admin(state, &["RECOVERY-ONE"]).await;
        let csrf = csrf(state).await;
        let signed = sign_in(state, &csrf, "RECOVERY-ONE", true).await;
        assert_eq!(signed.status(), StatusCode::OK);
        let session = cookie_value(&signed, "__Host-tl_session").expect("session");
        let refresh = cookie_value(&signed, "__Secure-tl_refresh").expect("refresh cookie");
        (csrf, session, refresh)
    }

    #[tokio::test]
    async fn full_sign_in_with_remember_sets_a_scoped_refresh_cookie() {
        let Some(db) = TestDb::migrated("auth-remember").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        ready_admin(&state, &["RECOVERY-ONE"]).await;
        let csrf = csrf(&state).await;
        let signed = sign_in(&state, &csrf, "RECOVERY-ONE", true).await;
        let set = cookies_named(&signed, "__Secure-tl_refresh");
        assert_eq!(set.len(), 1, "{set:?}");
        let text = &set[0];
        for attribute in [
            "HttpOnly",
            "Secure",
            "SameSite=Strict",
            "Path=/api/v1/auth/refresh",
            "Max-Age=2592000",
        ] {
            assert!(text.contains(attribute), "{attribute} missing in {text}");
        }
        assert!(cookie_value(&signed, "__Host-tl_session").is_some());
    }

    #[tokio::test]
    async fn sign_in_without_remember_or_without_second_factor_sets_no_refresh_cookie() {
        let Some(db) = TestDb::migrated("auth-no-remember").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let csrf = csrf(&state).await;
        let first_login = sign_in(&state, &csrf, "", true).await;
        assert!(cookie_value(&first_login, "__Host-tl_session").is_some());
        assert!(
            cookie_value(&first_login, "__Secure-tl_refresh").is_none(),
            "no device is remembered before the second factor is set up"
        );
        ready_admin(&state, &["RECOVERY-ONE"]).await;
        let plain = sign_in(&state, &csrf, "RECOVERY-ONE", false).await;
        assert!(cookie_value(&plain, "__Host-tl_session").is_some());
        assert!(cookie_value(&plain, "__Secure-tl_refresh").is_none());
        let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM device_tokens")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn refresh_rotates_the_cookie_and_opens_a_session() {
        let Some(db) = TestDb::migrated("auth-refresh").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let (_, _, token) = remembered(&state).await;
        let response = send(&state, refresh_request(Some(&token), Some(ORIGIN), true)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let session = cookie_value(&response, "__Host-tl_session").expect("session");
        let next = cookie_value(&response, "__Secure-tl_refresh").expect("rotated cookie");
        assert_ne!(next, token);
        let json: serde_json::Value = serde_json::from_str(&body(response).await).unwrap();
        assert!(
            json["csrf"].as_str().is_some_and(|csrf| !csrf.is_empty()),
            "{json}"
        );
        let me = send(
            &state,
            Request::builder()
                .uri("/api/v1/me")
                .header(header::COOKIE, format!("__Host-tl_session={session}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(me.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn refresh_requires_the_same_origin_and_the_app_header() {
        let Some(db) = TestDb::migrated("auth-origin").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let (_, _, token) = remembered(&state).await;
        let cross = send(
            &state,
            refresh_request(Some(&token), Some("https://evil.test"), true),
        )
        .await;
        assert_eq!(cross.status(), StatusCode::FORBIDDEN);
        let missing = send(&state, refresh_request(Some(&token), None, true)).await;
        assert_eq!(missing.status(), StatusCode::FORBIDDEN);
        let null = send(&state, refresh_request(Some(&token), Some("null"), true)).await;
        assert_eq!(null.status(), StatusCode::FORBIDDEN);
        let no_marker = send(&state, refresh_request(Some(&token), Some(ORIGIN), false)).await;
        assert_eq!(no_marker.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            cookies_named(&no_marker, "__Secure-tl_refresh"),
            Vec::<String>::new()
        );
        let ok = send(&state, refresh_request(Some(&token), Some(ORIGIN), true)).await;
        assert_eq!(
            ok.status(),
            StatusCode::OK,
            "refused requests did not burn the token"
        );
    }

    #[tokio::test]
    async fn unknown_or_missing_cookie_is_401_and_clears_the_cookie() {
        let Some(db) = TestDb::migrated("auth-unknown").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let missing = send(&state, refresh_request(None, Some(ORIGIN), true)).await;
        assert_eq!(missing.status(), StatusCode::UNAUTHORIZED);
        let unknown = send(&state, refresh_request(Some("forged"), Some(ORIGIN), true)).await;
        assert_eq!(unknown.status(), StatusCode::UNAUTHORIZED);
        let cleared = cookies_named(&unknown, "__Secure-tl_refresh");
        assert_eq!(cleared.len(), 1);
        assert!(
            cleared[0].contains("Max-Age=0") && cleared[0].contains("Path=/api/v1/auth/refresh")
        );
    }

    #[tokio::test]
    async fn logout_forgets_this_device() {
        let Some(db) = TestDb::migrated("auth-logout").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let (csrf, session, token) = remembered(&state).await;
        let out = send(
            &state,
            Request::builder()
                .method("POST")
                .uri("/api/v1/session/logout")
                .header(
                    header::COOKIE,
                    format!("tl_csrf={csrf}; __Host-tl_session={session}"),
                )
                .header("x-csrf-token", &csrf)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(out.status(), StatusCode::NO_CONTENT);
        let cleared = cookies_named(&out, "__Secure-tl_refresh");
        assert!(
            cleared.iter().any(|text| text.contains("Max-Age=0")),
            "{cleared:?}"
        );
        let refused = send(&state, refresh_request(Some(&token), Some(ORIGIN), true)).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn a_refreshed_session_still_logs_out_its_device() {
        let Some(db) = TestDb::migrated("auth-logout2").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let (csrf, _, token) = remembered(&state).await;
        let response = send(&state, refresh_request(Some(&token), Some(ORIGIN), true)).await;
        let session = cookie_value(&response, "__Host-tl_session").expect("session");
        let next = cookie_value(&response, "__Secure-tl_refresh").expect("rotated");
        send(
            &state,
            Request::builder()
                .method("POST")
                .uri("/api/v1/session/logout")
                .header(
                    header::COOKIE,
                    format!("tl_csrf={csrf}; __Host-tl_session={session}"),
                )
                .header("x-csrf-token", &csrf)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        let refused = send(&state, refresh_request(Some(&next), Some(ORIGIN), true)).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn security_lists_the_device_and_revokes_it() {
        let Some(db) = TestDb::migrated("auth-security").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let (csrf, session, token) = remembered(&state).await;
        let cookies = format!("tl_csrf={csrf}; __Host-tl_session={session}");
        let page = send(
            &state,
            Request::builder()
                .uri("/api/v1/security")
                .header(header::COOKIE, &cookies)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        let html = body(page).await;
        assert!(html.contains("TailsaTest/1.0 (Android)"), "{html}");
        assert!(!html.contains(&token), "the raw token is never shown");
        let (family,): (String,) = sqlx::query_as("SELECT family_id FROM device_tokens LIMIT 1")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert!(html.contains(&family));
        let revoked = send(
            &state,
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/security/devices/{family}/revoke"))
                .header(header::COOKIE, &cookies)
                .header("x-csrf-token", &csrf)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(revoked.status(), StatusCode::NO_CONTENT);
        let refused = send(&state, refresh_request(Some(&token), Some(ORIGIN), true)).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            me_status(&state, &session).await,
            StatusCode::UNAUTHORIZED,
            "the session this device opened ends with it"
        );
    }

    #[tokio::test]
    async fn changing_the_password_forgets_every_device_and_their_other_sessions() {
        let Some(db) = TestDb::migrated("auth-password").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let (csrf, session, token) = remembered(&state).await;
        let refreshed = send(&state, refresh_request(Some(&token), Some(ORIGIN), true)).await;
        let device_session = cookie_value(&refreshed, "__Host-tl_session").expect("session");
        let next = cookie_value(&refreshed, "__Secure-tl_refresh").expect("rotated");
        assert_eq!(me_status(&state, &device_session).await, StatusCode::OK);
        let changed = send(
            &state,
            Request::builder()
                .method("POST")
                .uri("/api/v1/security/password")
                .header(
                    header::COOKIE,
                    format!("tl_csrf={csrf}; __Host-tl_session={session}"),
                )
                .header("x-csrf-token", &csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "current": "test-password",
                        "password": "another-password-1",
                        "confirm": "another-password-1",
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(changed.status(), StatusCode::NO_CONTENT);
        let refused = send(&state, refresh_request(Some(&next), Some(ORIGIN), true)).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            me_status(&state, &device_session).await,
            StatusCode::UNAUTHORIZED,
            "the session the device opened is rejected"
        );
        assert_eq!(
            me_status(&state, &session).await,
            StatusCode::OK,
            "the session that changed the password stays"
        );
    }

    async fn me_status(state: &AppState, session: &str) -> StatusCode {
        send(
            state,
            Request::builder()
                .uri("/api/v1/me")
                .header(header::COOKIE, format!("__Host-tl_session={session}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .status()
    }
}
