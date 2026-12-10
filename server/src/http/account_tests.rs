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

    // A read token needs neither sudo nor the password.
    let token = json!({ "name": "home assistant", "scopes": ["read"] });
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

    give_test_password(&db, admin).await;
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
        Some(json!({
            "password": "temporary-pass-1",
            "reset_totp": true,
            "current_password": TEST_PASSWORD
        })),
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
    let (status, _, _) = post(
        format!("/api/v1/security/users/{admin}/delete"),
        Some(json!({ "current_password": TEST_PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Demote and delete the other account.
    let (status, _, _) = post(
        format!("/api/v1/security/users/{other}"),
        Some(json!({ "role": "user" })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _, _) = post(
        format!("/api/v1/security/users/{other}/delete"),
        Some(json!({ "current_password": TEST_PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM users")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(left, 1);
    let (status, _, _) = post(
        "/api/v1/security/users/999999/delete".to_owned(),
        Some(json!({ "current_password": TEST_PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

// ---------------------------------------------------------------------------
// Password re-entry for the sensitive actions (no more sudo window)

/// The password of the accounts made by [`give_test_password`] and `admin_tests::session_for`
/// (the bootstrap admin's).
const TEST_PASSWORD: &str = "test-password";

/// Gives `user_id` the password [`TEST_PASSWORD`].
async fn give_test_password(db: &TestDb, user_id: i64) {
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(user_id)
        .bind(crate::identity::test_password_hash(TEST_PASSWORD))
        .execute(&db.pool)
        .await
        .unwrap();
}

/// A set-up session with [`TEST_PASSWORD`], as a cookie header with the CSRF cookie.
async fn password_session(state: &crate::app::AppState, name: &str, role: &str) -> String {
    let raw = super::admin_tests::session_for(state, name, role).await;
    format!("__Host-tl_session={raw}; tl_csrf={CSRF}")
}

async fn user_id(db: &TestDb, name: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM users WHERE username = $1")
        .bind(name)
        .fetch_one(&db.pool)
        .await
        .unwrap()
}

async fn audit_count(db: &TestDb, action: &str, outcome: &str) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM audit_log WHERE action = $1 AND outcome = $2")
        .bind(action)
        .bind(outcome)
        .fetch_one(&db.pool)
        .await
        .unwrap()
}

async fn add_token(db: &TestDb, user: i64, name: &str, scopes: &[&str]) -> i64 {
    let scopes: Vec<String> = scopes.iter().map(|s| (*s).to_owned()).collect();
    sqlx::query_scalar(
        "INSERT INTO api_tokens (name, token_hash, user_id, scopes) VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(name)
    .bind(crate::crypto::sha256_hex(&format!("tl_{name}-{user}")))
    .bind(user)
    .bind(&scopes)
    .fetch_one(&db.pool)
    .await
    .unwrap()
}

async fn token_revoked(db: &TestDb, id: i64) -> bool {
    sqlx::query_scalar("SELECT revoked_at IS NOT NULL FROM api_tokens WHERE id = $1")
        .bind(id)
        .fetch_one(&db.pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn an_admin_token_needs_the_password_and_other_tokens_do_not() {
    let Some(db) = TestDb::migrated("reauth_tokens").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let session = password_session(&state, "boss", "admin").await;
    let post = |body: Value| {
        let state = state.clone();
        let session = session.clone();
        async move {
            send(
                &state,
                "POST",
                "/api/v1/security/tokens",
                &session,
                Some(CSRF),
                Some(body),
            )
            .await
        }
    };

    let (status, body, _) = post(json!({ "name": "ha", "scopes": ["read", "write"] })).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, body, _) = post(json!({ "name": "root", "scopes": ["admin"] })).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"], "confirm your password");
    let (status, body, _) = post(json!({
        "name": "root", "scopes": ["admin"], "current_password": "wrong-password"
    }))
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"], "incorrect password");
    let (status, body, _) = post(json!({
        "name": "root", "scopes": ["admin"], "current_password": TEST_PASSWORD
    }))
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["token"].as_str().unwrap().starts_with("tl_"));

    assert_eq!(audit_count(&db, "reauth", "failure").await, 1);
    assert_eq!(audit_count(&db, "reauth", "ok").await, 1);
    let leaked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_log WHERE detail::text LIKE '%password%' AND detail::text LIKE '%wrong%'",
    )
    .fetch_one(&db.pool)
    .await
    .unwrap();
    assert_eq!(leaked, 0, "no password in the audit log");
}

#[tokio::test]
async fn admin_writes_that_needed_sudo_now_need_only_the_admin_role() {
    let Some(db) = TestDb::migrated("reauth_plain_admin").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let session = password_session(&state, "boss", "admin").await;
    let kid = super::contract_tests::user(&db, "kid", "user", true).await;
    let car = super::contract_tests::vehicle(&db, "TESTVIN0000000001", "Test car").await;
    let post = |uri: String, body: Value| {
        let state = state.clone();
        let session = session.clone();
        async move { send(&state, "POST", &uri, &session, Some(CSRF), Some(body)).await }
    };
    let (status, body, _) = post(
        "/api/v1/security/users".to_owned(),
        json!({ "username": "guest", "password": "long-enough-pass", "role": "user" }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    let (status, body, _) = post(
        format!("/api/v1/security/users/{kid}"),
        json!({ "role": "admin" }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    let (status, body, _) = post(
        "/api/v1/security/access".to_owned(),
        json!({ "user_id": kid, "vehicle_id": car, "role": "viewer" }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    let token = add_token(&db, kid, "kid-read", &["read"]).await;
    let (status, body, _) =
        post(format!("/api/v1/security/tokens/{token}/revoke"), json!({})).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    // A plain user still cannot.
    let user = password_session(&state, "household", "user").await;
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/users",
        &user,
        Some(CSRF),
        Some(json!({ "username": "x", "password": "long-enough-pass", "role": "user" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // The old sudo endpoint answers but grants nothing; `sudo` stays false.
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/sudo",
        &session,
        Some(CSRF),
        Some(json!({ "password": TEST_PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, me, _) = send(&state, "GET", "/api/v1/session", &session, None, None).await;
    assert_eq!(me["sudo"], false);
    assert_eq!(me["admin"], true);
}

#[tokio::test]
async fn resetting_or_deleting_another_account_needs_the_password() {
    let Some(db) = TestDb::migrated("reauth_users").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let session = password_session(&state, "boss", "admin").await;
    let kid = super::contract_tests::user(&db, "kid", "user", true).await;
    let post = |uri: String, body: Value| {
        let state = state.clone();
        let session = session.clone();
        async move { send(&state, "POST", &uri, &session, Some(CSRF), Some(body)).await }
    };
    let update = format!("/api/v1/security/users/{kid}");
    for change in [
        json!({ "password": "temporary-pass-1" }),
        json!({ "reset_totp": true }),
    ] {
        let (status, body, _) = post(update.clone(), change.clone()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{change}");
        assert_eq!(body["error"], "confirm your password");
        let mut wrong = change.clone();
        wrong["current_password"] = json!("wrong-password");
        let (status, body, _) = post(update.clone(), wrong).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{change}");
        assert_eq!(body["error"], "incorrect password");
        let mut right = change.clone();
        right["current_password"] = json!(TEST_PASSWORD);
        let (status, body, _) = post(update.clone(), right).await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{change}: {body}");
    }

    let delete = format!("/api/v1/security/users/{kid}/delete");
    let (status, body, _) = send(&state, "POST", &delete, &session, Some(CSRF), None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"], "confirm your password");
    let (status, _, _) = post(
        delete.clone(),
        json!({ "current_password": "wrong-password" }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(user_id(&db, "kid").await, kid, "still there");
    let (status, body, _) = post(delete, json!({ "current_password": TEST_PASSWORD })).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
}

#[tokio::test]
async fn replacing_your_own_two_factor_needs_the_password() {
    let Some(db) = TestDb::migrated("reauth_totp").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    // Any account, not only admins: it is your own second factor.
    let session = password_session(&state, "household", "user").await;
    let start = |body: Value| {
        let state = state.clone();
        let session = session.clone();
        async move {
            send(
                &state,
                "POST",
                "/api/v1/security/totp",
                &session,
                Some(CSRF),
                Some(body),
            )
            .await
        }
    };
    let (status, body, _) = start(json!({ "reset": true })).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"], "confirm your password");
    let (status, body, _) =
        start(json!({ "reset": true, "current_password": "wrong-password" })).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"], "incorrect password");
    let (status, body, _) =
        start(json!({ "reset": true, "current_password": TEST_PASSWORD })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(
        body["otpauth_uri"]
            .as_str()
            .unwrap()
            .starts_with("otpauth://totp/")
    );
}

#[tokio::test]
async fn wrong_passwords_on_sensitive_actions_count_as_failed_sign_ins() {
    let Some(db) = TestDb::migrated("reauth_throttle").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let session = password_session(&state, "boss", "admin").await;
    let wrong =
        json!({ "name": "root", "scopes": ["admin"], "current_password": "wrong-password" });
    let mut locked_at = None;
    for attempt in 1..=12 {
        let (status, _, _) = send(
            &state,
            "POST",
            "/api/v1/security/tokens",
            &session,
            Some(CSRF),
            Some(wrong.clone()),
        )
        .await;
        if status == StatusCode::TOO_MANY_REQUESTS {
            locked_at = Some(attempt);
            break;
        }
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "attempt {attempt}"
        );
    }
    assert!(locked_at.is_some(), "the login throttle stops the guessing");
    // Locked: even the right password is refused, and so is a sign-in from the same address.
    let right = json!({ "name": "root", "scopes": ["admin"], "current_password": TEST_PASSWORD });
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/security/tokens",
        &session,
        Some(CSRF),
        Some(right),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    let (status, _, _) = send(
        &state,
        "POST",
        "/api/v1/session",
        &format!("tl_csrf={CSRF}"),
        Some(CSRF),
        Some(json!({ "username": "boss", "password": TEST_PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(audit_count(&db, "reauth", "locked").await >= 1);
}

#[tokio::test]
async fn demoting_or_resetting_an_account_revokes_its_api_tokens() {
    let Some(db) = TestDb::migrated("reauth_token_revoke").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let session = password_session(&state, "boss", "admin").await;
    let boss = user_id(&db, "boss").await;
    let deputy = super::contract_tests::user(&db, "deputy", "admin", true).await;
    let kid = super::contract_tests::user(&db, "kid", "user", true).await;
    let guest = super::contract_tests::user(&db, "guest", "user", true).await;
    let deputy_token = add_token(&db, deputy, "deputy-admin", &["admin"]).await;
    let kid_token = add_token(&db, kid, "kid-read", &["read"]).await;
    let guest_token = add_token(&db, guest, "guest-read", &["read"]).await;
    let boss_token = add_token(&db, boss, "boss-admin", &["admin"]).await;
    let post = |uri: String, body: Value| {
        let state = state.clone();
        let session = session.clone();
        async move { send(&state, "POST", &uri, &session, Some(CSRF), Some(body)).await }
    };

    // Promotion keeps the tokens.
    let (status, _, _) = post(
        format!("/api/v1/security/users/{guest}"),
        json!({ "role": "admin" }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!token_revoked(&db, guest_token).await);

    let (status, _, _) = post(
        format!("/api/v1/security/users/{deputy}"),
        json!({ "role": "user" }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(token_revoked(&db, deputy_token).await, "demoted admin");

    let (status, _, _) = post(
        format!("/api/v1/security/users/{kid}"),
        json!({ "password": "temporary-pass-1", "current_password": TEST_PASSWORD }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(token_revoked(&db, kid_token).await, "password reset");

    let (status, _, _) = post(
        format!("/api/v1/security/users/{guest}"),
        json!({ "reset_totp": true, "current_password": TEST_PASSWORD }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(token_revoked(&db, guest_token).await, "two-factor reset");
    assert!(
        !token_revoked(&db, boss_token).await,
        "other accounts keep theirs"
    );
}

/// Two admins removing each other at the same moment must not leave the logger without one.
#[tokio::test]
async fn two_admins_removing_each_other_at_once_leave_an_admin() {
    let Some(db) = TestDb::migrated("reauth_last_admin_race").await else {
        return;
    };
    for round in 0..10 {
        sqlx::query("DELETE FROM users")
            .execute(&db.pool)
            .await
            .unwrap();
        let a = super::contract_tests::user(&db, &format!("a{round}"), "admin", true).await;
        let b = super::contract_tests::user(&db, &format!("b{round}"), "admin", true).await;
        let demote = crate::identity::UserChange {
            role: Some("user"),
            ..Default::default()
        };
        if round % 2 == 0 {
            let _ = tokio::join!(
                crate::identity::delete_user(&db.pool, a, b),
                crate::identity::delete_user(&db.pool, b, a),
            );
        } else {
            let _ = tokio::join!(
                crate::identity::update_user(&db.pool, a, b, &demote),
                crate::identity::update_user(&db.pool, b, a, &demote),
            );
        }
        let admins: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE role = 'admin'")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(admins, 1, "round {round}");
    }
}

/// An admin demoted while their request was in flight no longer acts as one.
#[tokio::test]
async fn a_demoted_admin_cannot_finish_an_admin_change() {
    let Some(db) = TestDb::migrated("reauth_stale_actor").await else {
        return;
    };
    let a = super::contract_tests::user(&db, "a", "user", true).await;
    let b = super::contract_tests::user(&db, "b", "admin", true).await;
    let c = super::contract_tests::user(&db, "c", "admin", true).await;
    let d = super::contract_tests::user(&db, "d", "user", true).await;
    let promote = crate::identity::UserChange {
        role: Some("admin"),
        ..Default::default()
    };
    // `a` passed the HTTP admin check, then lost the role before the change ran.
    assert!(
        crate::identity::update_user(&db.pool, a, d, &promote)
            .await
            .is_err()
    );
    assert!(crate::identity::delete_user(&db.pool, a, c).await.is_err());
    assert!(
        crate::identity::update_user(&db.pool, b, d, &promote)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn remote_controls_need_an_owner_session_a_key_and_a_tesla_sign_in() {
    let Some(db) = TestDb::migrated("account_controls").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = super::contract_tests::vehicle(&db, "5YJ3E1EA0SF000001", "Faucon").await;
    let owner = super::contract_tests::user(&db, "owner", "user", true).await;
    let viewer = super::contract_tests::user(&db, "viewer", "user", true).await;
    for (user, role) in [(owner, "owner"), (viewer, "viewer")] {
        sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
            .bind(user)
            .bind(car)
            .bind(role)
            .execute(&db.pool)
            .await
            .unwrap();
    }
    let session = |user| {
        let db = &db;
        async move {
            format!(
                "{}; tl_csrf={CSRF}",
                super::contract_tests::session(db, user).await
            )
        }
    };
    let owner_cookie = session(owner).await;
    let viewer_cookie = session(viewer).await;
    let uri = format!("/api/v1/vehicles/{car}/commands");

    // A viewer may read the controls' state, never send one.
    let (status, body, _) = send(
        &state,
        "GET",
        &format!("/api/v1/vehicles/{car}/controls"),
        &viewer_cookie,
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["available"], false);
    assert_eq!(body["reason"], "read_only");
    let (status, _, _) = send(
        &state,
        "POST",
        &uri,
        &viewer_cookie,
        Some(CSRF),
        Some(json!({ "command": "lock" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // The owner: values are checked, then the missing Tesla sign-in is reported.
    let (status, _, _) = send(
        &state,
        "POST",
        &uri,
        &owner_cookie,
        Some(CSRF),
        Some(json!({ "command": "set_temperature", "value": 40 })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _, _) = send(
        &state,
        "POST",
        &uri,
        &owner_cookie,
        Some(CSRF),
        Some(json!({ "command": "self_destruct" })),
    )
    .await;
    assert!(status.is_client_error());
    let (status, body, _) = send(
        &state,
        "POST",
        &uri,
        &owner_cookie,
        Some(CSRF),
        Some(json!({ "command": "lock" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let code = body["error"].as_str().unwrap();
    assert!(code == "not_connected" || code == "no_key", "{code}");
    let (_, body, _) = send(
        &state,
        "GET",
        &format!("/api/v1/vehicles/{car}/controls"),
        &owner_cookie,
        None,
        None,
    )
    .await;
    assert_eq!(body["reason"], code);

    // Without a session: no controls.
    let (status, _, _) = send(
        &state,
        "POST",
        &uri,
        "",
        Some(CSRF),
        Some(json!({ "command": "lock" })),
    )
    .await;
    assert!(status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_pull_to_refresh_wake_follows_the_rules_of_the_commands() {
    let Some(db) = TestDb::migrated("account_wake").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = super::contract_tests::vehicle(&db, "5YJ3E1EA0SF000003", "Faucon").await;
    let owner = super::contract_tests::user(&db, "wowner", "user", true).await;
    let viewer = super::contract_tests::user(&db, "wviewer", "user", true).await;
    for (user, role) in [(owner, "owner"), (viewer, "viewer")] {
        sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
            .bind(user)
            .bind(car)
            .bind(role)
            .execute(&db.pool)
            .await
            .unwrap();
    }
    let cookie = |user| {
        let db = &db;
        async move {
            format!(
                "{}; tl_csrf={CSRF}",
                super::contract_tests::session(db, user).await
            )
        }
    };
    let owner_cookie = cookie(owner).await;
    let viewer_cookie = cookie(viewer).await;
    let uri = format!("/api/v1/vehicles/{car}/wake");

    // A viewer may not wake the car.
    let (status, _, _) = send(&state, "POST", &uri, &viewer_cookie, Some(CSRF), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // A write needs the CSRF header like every other one.
    let (status, _, _) = send(&state, "POST", &uri, &owner_cookie, None, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // An unknown car.
    let (status, _, _) = send(
        &state,
        "POST",
        &format!("/api/v1/vehicles/{}/wake", car + 1000),
        &owner_cookie,
        Some(CSRF),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // The owner, with no key or no Tesla sign-in on this test server: the reason, no wake.
    let (status, body, _) = send(&state, "POST", &uri, &owner_cookie, Some(CSRF), None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let code = body["error"].as_str().unwrap();
    assert!(code == "not_connected" || code == "no_key", "{code}");
    // No session: nothing.
    let (status, _, _) = send(&state, "POST", &uri, "", Some(CSRF), None).await;
    assert!(status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_summary_carries_totals_the_last_30_days_and_a_short_place() {
    let Some(db) = TestDb::migrated("account_summary_extras").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = super::contract_tests::vehicle(&db, "5YJ3E1EA0SF000002", "Faucon").await;
    let admin = super::contract_tests::user(&db, "boss", "admin", true).await;
    let cookie = format!(
        "{}; tl_csrf={CSRF}",
        super::contract_tests::session(&db, admin).await
    );
    sqlx::query(
        "INSERT INTO drives (vehicle_id, start_at, end_at, distance_km, source)
         VALUES ($1, now() - interval '3 days', now() - interval '3 days' + interval '20 minutes', 12.5, 'poll'),
                ($1, now() - interval '90 days', now() - interval '90 days' + interval '1 hour', 80, 'poll')",
    )
    .bind(car)
    .execute(&db.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO charges (vehicle_id, start_at, end_at, energy_added_kwh, source)
         VALUES ($1, now() - interval '2 days', now() - interval '2 days' + interval '1 hour', 20, 'poll')",
    )
    .bind(car)
    .execute(&db.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO geofences (name, latitude, longitude, radius_m) VALUES ('Home', 48.0, 2.0, 100)",
    )
    .execute(&db.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO vehicle_state (vehicle_id, activity, latitude, longitude, climate_on, tpms_pressure_fl, update_status)
         VALUES ($1, 'asleep', 48.0, 2.0, true, 2.9, 'available')",
    )
    .bind(car)
    .execute(&db.pool)
    .await
    .unwrap();
    let (status, body, _) = send(
        &state,
        "GET",
        &format!("/api/v1/vehicles/{car}/summary"),
        &cookie,
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["vin"], "5YJ3E1EA0SF000002");
    assert_eq!(body["totals"]["drives"], 2);
    assert_eq!(body["totals"]["charges"], 1);
    assert_eq!(body["last_30_days"]["drives"], 1);
    assert_eq!(body["last_30_days"]["distance_km"], 12.5);
    assert_eq!(body["live"]["climate_on"], true);
    assert_eq!(body["live"]["tyres_bar"]["front_left"], 2.9);
    assert_eq!(body["live"]["update_available"], true);
    assert_eq!(body["place"]["short"], "Home");
    assert_eq!(body["place"]["geofence"], true);
    let (status, body, _) = send(
        &state,
        "GET",
        &format!("/api/v1/vehicles/{car}/location"),
        &cookie,
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["latitude"], 48.0);
    assert_eq!(body["place"]["name"], "Home");
}

#[tokio::test]
async fn controls_and_summary_tell_how_long_ago_the_car_confirmed_each_state() {
    let Some(db) = TestDb::migrated("account_control_ages").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = super::contract_tests::vehicle(&db, "5YJ3E1EA0SF000003", "Faucon").await;
    let owner = super::contract_tests::user(&db, "owner3", "user", true).await;
    sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, 'owner')")
        .bind(owner)
        .bind(car)
        .execute(&db.pool)
        .await
        .unwrap();
    let cookie = format!(
        "{}; tl_csrf={CSRF}",
        super::contract_tests::session(&db, owner).await
    );
    // Climate seen 10 minutes ago, the lock 30 s ago, two windows at different times; the
    // sentry value was set by a command and never confirmed.
    sqlx::query(
        "INSERT INTO vehicle_state (vehicle_id, activity, climate_on, climate_on_seen_at, locked,
                locked_seen_at, sentry_mode, fd_window, fd_window_seen_at, rp_window,
                rp_window_seen_at)
         VALUES ($1, 'online', true, now() - interval '600 seconds', true,
                 now() - interval '30 seconds', true, 0, now() - interval '20 seconds', 0,
                 now() - interval '90 seconds')",
    )
    .bind(car)
    .execute(&db.pool)
    .await
    .unwrap();
    let (status, body, _) = send(
        &state,
        "GET",
        &format!("/api/v1/vehicles/{car}/controls"),
        &cookie,
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let ages = &body["age_s"];
    let near = |value: &Value, expected: i64| {
        let got = value
            .as_i64()
            .unwrap_or_else(|| panic!("{value} is not a number"));
        assert!(
            (expected..expected + 5).contains(&got),
            "{got} vs {expected}"
        );
    };
    near(&ages["climate_on"], 600);
    near(&ages["locked"], 30);
    near(&ages["windows_open"], 90);
    assert!(
        ages["sentry"].is_null(),
        "never confirmed is unknown, not 0"
    );
    assert!(ages["frunk_open"].is_null());

    let (status, body, _) = send(
        &state,
        "GET",
        &format!("/api/v1/vehicles/{car}/summary"),
        &cookie,
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    near(&body["live"]["age_s"]["climate_on"], 600);
    near(&body["live"]["age_s"]["locked"], 30);
    assert!(body["live"]["age_s"]["sentry"].is_null());
}
