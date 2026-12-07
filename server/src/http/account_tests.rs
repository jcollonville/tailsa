// SPDX-License-Identifier: AGPL-3.0-only

//! The sign-in, first sign-in and security JSON routes used by Tailsa.

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::app::test_state;
use crate::http::router;
use crate::test_util::TestDb;

const CSRF: &str = "csrf-token-for-tests";

async fn send(
    state: &crate::app::AppState,
    method: &str,
    uri: &str,
    cookies: &str,
    csrf: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value, Vec<String>) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::HOST, "logger.example.com")
        .header(header::ORIGIN, "https://logger.example.com");
    if !cookies.is_empty() {
        builder = builder.header(header::COOKIE, cookies);
    }
    if let Some(token) = csrf {
        builder = builder.header("x-csrf-token", token);
    }
    let request = match body {
        Some(body) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string())),
        None => builder.body(Body::empty()),
    }
    .unwrap();
    let response = router(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let set_cookies = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok().map(str::to_owned))
        .collect();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        set_cookies,
    )
}

fn session_from(set_cookies: &[String]) -> String {
    let raw = set_cookies
        .iter()
        .find_map(|c| c.strip_prefix("__Host-tl_session="))
        .and_then(|rest| rest.split(';').next())
        .expect("session cookie");
    format!("__Host-tl_session={raw}; tl_csrf={CSRF}")
}

#[tokio::test]
async fn the_first_sign_in_runs_entirely_through_the_api() {
    let Some(db) = TestDb::migrated("account_first_sign_in").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    // test_state's bootstrap admin: must change the password, no 2FA yet.
    let (status, body, cookies) = send(&state, "GET", "/api/v1/session", "", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["signed_in"], false);
    assert!(cookies.iter().any(|c| c.starts_with("tl_csrf=")));

    let anonymous = format!("tl_csrf={CSRF}");
    let login = json!({ "username": "admin", "password": "test-password" });
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/session",
        &anonymous,
        None,
        Some(login.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "no CSRF header");
    let wrong = json!({ "username": "admin", "password": "nope-nope-nope" });
    let (status, body, _) = send(
        &state,
        "POST",
        "/api/v1/session",
        &anonymous,
        Some(CSRF),
        Some(wrong),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(body["error"].is_string());

    let (status, body, cookies) = send(
        &state,
        "POST",
        "/api/v1/session",
        &anonymous,
        Some(CSRF),
        Some(login),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["needs_setup"], true);
    assert_eq!(body["must_change_password"], true);
    let session = session_from(&cookies);

    // The read API stays closed until setup is done.
    let (status, _, _) = send(&state, "GET", "/api/v1/vehicles", &session, None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/totp",
        &session,
        Some(CSRF),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "password first");

    let mismatch =
        json!({ "current": "test-password", "password": "correct-horse-1", "confirm": "other" });
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/password",
        &session,
        Some(CSRF),
        Some(mismatch),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let change = json!({ "current": "test-password", "password": "correct-horse-1", "confirm": "correct-horse-1" });
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/password",
        &session,
        Some(CSRF),
        Some(change),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, secret, _) = send(
        &state,
        "POST",
        "/api/v1/security/totp",
        &session,
        Some(CSRF),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{secret}");
    assert!(secret["qr_svg"].as_str().unwrap().contains("<svg"));
    assert!(
        secret["otpauth_uri"]
            .as_str()
            .unwrap()
            .starts_with("otpauth://totp/")
    );
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/totp/confirm",
        &session,
        Some(CSRF),
        Some(json!({ "code": "000000" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let code = crate::identity::current_totp(secret["secret"].as_str().unwrap()).unwrap();
    let (status, codes, _) = send(
        &state,
        "POST",
        "/api/v1/security/totp/confirm",
        &session,
        Some(CSRF),
        Some(json!({ "code": code })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{codes}");
    assert!(codes["recovery_codes"].as_array().unwrap().len() >= 8);

    let (status, body, _) = send(&state, "GET", "/api/v1/session", &session, None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["needs_setup"], false);
    let (status, _, _) = send(&state, "GET", "/api/v1/vehicles", &session, None, None).await;
    assert_eq!(status, StatusCode::OK);

    let (status, security, _) = send(&state, "GET", "/api/v1/security", &session, None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(security["admin"], true);
    assert!(
        security["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["current"] == true)
    );

    // Tokens need sudo.
    let token = json!({ "name": "home assistant", "scopes": ["read"] });
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/tokens",
        &session,
        Some(CSRF),
        Some(token.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/sudo",
        &session,
        Some(CSRF),
        Some(json!({ "password": "wrong-password" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/sudo",
        &session,
        Some(CSRF),
        Some(json!({ "password": "correct-horse-1" })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, created, _) = send(
        &state,
        "POST",
        "/api/v1/security/tokens",
        &session,
        Some(CSRF),
        Some(token),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert!(created["token"].as_str().unwrap().starts_with("tl_"));
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/tokens",
        &session,
        Some(CSRF),
        Some(json!({ "name": "x", "scopes": ["root"] })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let (status, _, cookies) = send(
        &state,
        "POST",
        "/api/v1/session/logout",
        &session,
        Some(CSRF),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(cookies.iter().any(|c| c.starts_with("__Host-tl_session=;")));
    let (_, body, _) = send(&state, "GET", "/api/v1/session", &session, None, None).await;
    assert_eq!(body["signed_in"], false);
}

#[tokio::test]
async fn security_lists_are_for_admins_and_writes_need_the_csrf_header() {
    let Some(db) = TestDb::migrated("account_security_roles").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let id = super::contract_tests::user(&db, "viewer", "user", true).await;
    let session = format!(
        "{}; tl_csrf={CSRF}",
        super::contract_tests::session(&db, id).await
    );
    let (status, body, _) = send(&state, "GET", "/api/v1/security", &session, None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["admin"], false);
    assert_eq!(body["sessions"], json!([]));
    assert_eq!(body["audit"], json!([]));
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/sudo",
        &session,
        None,
        Some(json!({ "password": "x" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let fake = "a".repeat(64);
    let (status, _, _) = send(
        &state,
        "POST",
        &format!("/api/v1/security/sessions/{fake}/revoke"),
        &session,
        Some(CSRF),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _, _) = send(&state, "GET", "/api/v1/security", "", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn totp_required_false_skips_second_factor_and_setup() {
    let Some(db) = TestDb::migrated("account_totp_optional").await else {
        return;
    };
    let state = crate::app::test_state_env(db.pool.clone(), &[("TOTP_REQUIRED", "false")]).await;
    assert!(!state.inner.config.totp_required);
    // Migrations leave the users table empty; bootstrap creates the admin account.
    crate::identity::bootstrap(&db.pool, &state.inner.config)
        .await
        .unwrap();

    sqlx::query(
        "UPDATE users SET must_change_password = false, totp_enabled = true
         WHERE username = 'admin'",
    )
    .execute(&db.pool)
    .await
    .unwrap();
    // Seed a real authenticator secret so a required login would demand a code.
    let raw = b"12345678901234567890";
    let sealed = crate::crypto::seal(
        crate::crypto::derive_encryption_key("test-key")
            .unwrap()
            .primary(),
        raw,
    )
    .unwrap();
    sqlx::query("UPDATE users SET totp_secret = $1 WHERE username = 'admin'")
        .bind(&sealed)
        .execute(&db.pool)
        .await
        .unwrap();

    let anonymous = format!("tl_csrf={CSRF}");
    let (status, body, cookies) = send(
        &state,
        "POST",
        "/api/v1/session",
        &anonymous,
        Some(CSRF),
        Some(json!({
            "username": "admin",
            "password": "test-password",
            "totp": ""
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["totp_required"], false);
    assert_eq!(body["totp_enabled"], true);
    assert_eq!(body["needs_setup"], false);
    let session = session_from(&cookies);

    let (status, body, _) = send(&state, "GET", "/api/v1/session", &session, None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["needs_setup"], false);
    assert_eq!(body["totp_required"], false);

    let (status, _, _) = send(&state, "GET", "/api/v1/vehicles", &session, None, None).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn admins_manage_other_accounts_but_not_their_own_role_or_the_last_admin() {
    let Some(db) = TestDb::migrated("account_user_admin").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let admin = super::contract_tests::user(&db, "boss", "admin", true).await;
    let other = super::contract_tests::user(&db, "kid", "user", true).await;
    let session = format!(
        "{}; tl_csrf={CSRF}",
        super::contract_tests::session(&db, admin).await
    );
    let theirs = super::contract_tests::session(&db, other).await;
    sqlx::query("INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, 'abc')")
        .bind(other)
        .execute(&db.pool)
        .await
        .unwrap();
    let post = |uri: String, body: Option<Value>| {
        let state = state.clone();
        let session = session.clone();
        async move { send(&state, "POST", &uri, &session, Some(CSRF), body).await }
    };

    // Without sudo: refused.
    let (status, _, _) = post(
        format!("/api/v1/security/users/{other}"),
        Some(json!({ "role": "admin" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    sqlx::query("UPDATE sessions SET sudo_until = now() + interval '5 minutes' WHERE user_id = $1")
        .bind(admin)
        .execute(&db.pool)
        .await
        .unwrap();

    // The list carries the two-factor and password state.
    let (_, body, _) = send(&state, "GET", "/api/v1/security", &session, None, None).await;
    let kid = body["users"]
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["username"] == "kid")
        .unwrap()
        .clone();
    assert_eq!(kid["totp_enabled"], true);
    assert_eq!(kid["must_change_password"], false);
    assert_eq!(kid["current"], false);

    // Promote, then reset password and two-factor: forced change, signed out everywhere.
    let (status, _, _) = post(
        format!("/api/v1/security/users/{other}"),
        Some(json!({ "role": "admin" })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, body, _) = post(
        format!("/api/v1/security/users/{other}"),
        Some(json!({ "password": "short" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let (status, _, _) = post(
        format!("/api/v1/security/users/{other}"),
        Some(json!({ "password": "temporary-pass-1", "reset_totp": true })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (role, must_change, totp): (String, bool, bool) =
        sqlx::query_as("SELECT role, must_change_password, totp_enabled FROM users WHERE id = $1")
            .bind(other)
            .fetch_one(&db.pool)
            .await
            .unwrap();
    assert_eq!((role.as_str(), must_change, totp), ("admin", true, false));
    let codes: i64 = sqlx::query_scalar("SELECT count(*) FROM recovery_codes WHERE user_id = $1")
        .bind(other)
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(codes, 0);
    let (_, body, _) = send(&state, "GET", "/api/v1/session", &theirs, None, None).await;
    assert_eq!(body["signed_in"], false);

    // Not on yourself.
    let (status, _, _) = post(
        format!("/api/v1/security/users/{admin}"),
        Some(json!({ "role": "user" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _, _) = post(format!("/api/v1/security/users/{admin}/delete"), None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Demote and delete the other account.
    let (status, _, _) = post(
        format!("/api/v1/security/users/{other}"),
        Some(json!({ "role": "user" })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _, _) = post(format!("/api/v1/security/users/{other}/delete"), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM users")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(left, 1);
    let (status, _, _) = post("/api/v1/security/users/999999/delete".to_owned(), None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}
