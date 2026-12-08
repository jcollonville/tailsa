// SPDX-License-Identifier: AGPL-3.0-only

//! Who may run the Settings, System and Tesla connection actions.

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::app::{AppState, test_state};
use crate::http::router;
use crate::test_util::TestDb;

const CSRF: &str = "csrf-token-for-tests";

/// A signed-in, set-up session for `username`, created as `role` if missing.
pub(super) async fn session_for(app: &AppState, username: &str, role: &str) -> String {
    crate::identity::bootstrap(&app.inner.db, &app.inner.config)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO users (username, password_hash, role, must_change_password, totp_enabled)
         SELECT $1, password_hash, $2, false, true FROM users WHERE username = 'admin'
         ON CONFLICT (username) DO UPDATE SET role = $2, must_change_password = false, totp_enabled = true",
    )
    .bind(username)
    .bind(role)
    .execute(&app.inner.db)
    .await
    .unwrap();
    let user_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = $1")
        .bind(username)
        .fetch_one(&app.inner.db)
        .await
        .unwrap();
    crate::identity::insert_session(&app.inner.db, user_id, "127.0.0.1")
        .await
        .unwrap()
        .id
}

async fn send(
    app: &AppState,
    method: &str,
    uri: &str,
    session: &str,
    body: Option<Value>,
) -> StatusCode {
    let builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::HOST, "127.0.0.1:4000")
        .header(header::ORIGIN, "http://127.0.0.1:4000")
        .header(
            header::COOKIE,
            format!("__Host-tl_session={session}; tl_csrf={CSRF}"),
        )
        .header("x-csrf-token", CSRF);
    let request = match body {
        Some(body) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string())),
        None => builder.body(Body::empty()),
    }
    .unwrap();
    router(app.clone()).oneshot(request).await.unwrap().status()
}

#[tokio::test]
async fn a_user_session_cannot_run_global_fleet_actions() {
    let Some(db) = TestDb::migrated("admin_fleet_user").await else {
        return;
    };
    let app = test_state(db.pool.clone()).await;
    let user = session_for(&app, "household", "user").await;
    for uri in ["/api/v1/connection/telemetry", "/api/v1/connection/refresh"] {
        assert_eq!(
            send(&app, "POST", uri, &user, None).await,
            StatusCode::FORBIDDEN,
            "{uri}"
        );
    }
    let wrong = json!({ "confirm": "not-the-word" });
    assert_eq!(
        send(
            &app,
            "POST",
            "/api/v1/connection/disconnect",
            &user,
            Some(wrong)
        )
        .await,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn an_admin_disconnects_fleet_without_sudo() {
    let Some(db) = TestDb::migrated("admin_fleet_admin").await else {
        return;
    };
    let app = test_state(db.pool.clone()).await;
    let admin = session_for(&app, "admin", "admin").await;
    // A wrong confirmation word stops the action after the access check.
    let wrong = json!({ "confirm": "not-the-word" });
    assert_eq!(
        send(
            &app,
            "POST",
            "/api/v1/connection/disconnect",
            &admin,
            Some(wrong)
        )
        .await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

#[tokio::test]
async fn an_admin_resends_telemetry_without_sudo() {
    let Some(db) = TestDb::migrated("admin_fleet_resend").await else {
        return;
    };
    let app = test_state(db.pool.clone()).await;
    let admin = session_for(&app, "admin", "admin").await;
    // Telemetry is off in the test state: the action runs and is refused.
    assert_eq!(
        send(&app, "POST", "/api/v1/connection/telemetry", &admin, None).await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

#[tokio::test]
async fn an_admin_redirects_outbound_data_without_sudo() {
    let Some(db) = TestDb::migrated("admin_settings_outbound").await else {
        return;
    };
    let app = test_state(db.pool.clone()).await;
    let admin = session_for(&app, "admin", "admin").await;
    let user = session_for(&app, "household", "user").await;
    let changes = [
        ("MQTT_HOST", "mqtt.example.net"),
        ("MQTT_PORT", "8883"),
        ("NOMINATIM_URL", "https://nominatim.example.net"),
    ];
    for (key, value) in changes {
        let uri = format!("/api/v1/settings/{key}");
        let body = json!({ "value": value });
        assert_eq!(
            send(&app, "PUT", &uri, &user, Some(body.clone())).await,
            StatusCode::FORBIDDEN,
            "{key}"
        );
        assert_eq!(
            send(&app, "PUT", &uri, &admin, Some(body)).await,
            StatusCode::NO_CONTENT,
            "{key}"
        );
    }
    // The destination is audited with its value.
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_log WHERE action = 'settings.change' AND detail::text LIKE '%mqtt.example.net%'",
    )
    .fetch_one(&app.inner.db)
    .await
    .unwrap();
    assert_eq!(audited, 1);
}

#[tokio::test]
async fn the_backup_needs_an_admin_and_the_password() {
    let Some(db) = TestDb::migrated("admin_backup").await else {
        return;
    };
    let app = test_state(db.pool.clone()).await;
    let admin = session_for(&app, "admin", "admin").await;
    let user = session_for(&app, "household", "user").await;
    let uri = "/api/v1/system/backup";
    let right = json!({ "current_password": "test-password" });
    assert_eq!(
        send(&app, "POST", uri, &user, Some(right.clone())).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(&app, "POST", uri, &admin, Some(json!({}))).await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        send(
            &app,
            "POST",
            uri,
            &admin,
            Some(json!({ "current_password": "wrong-password" }))
        )
        .await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    // Past the checks: the dump runs (or pg_dump is missing on this machine).
    let status = send(&app, "POST", uri, &admin, Some(right)).await;
    assert!(
        status == StatusCode::OK || status == StatusCode::BAD_GATEWAY,
        "{status}"
    );
    // The old link no longer serves a dump.
    let old = send(&app, "GET", "/system/backup", &admin, None).await;
    assert_ne!(old, StatusCode::OK);
    assert_ne!(old, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn an_admin_purges_a_drive_without_sudo() {
    let Some(db) = TestDb::migrated("admin_purge").await else {
        return;
    };
    let app = test_state(db.pool.clone()).await;
    let admin = session_for(&app, "admin", "admin").await;
    let user = session_for(&app, "household", "user").await;
    let car = super::contract_tests::vehicle(&db, "TESTVIN0000000002", "Test car").await;
    sqlx::query(
        "INSERT INTO vehicle_access (user_id, vehicle_id, role)
         SELECT id, $1, 'owner' FROM users WHERE username IN ('admin', 'household')
         ON CONFLICT DO NOTHING",
    )
    .bind(car)
    .execute(&app.inner.db)
    .await
    .unwrap();
    let uri = format!("/api/v1/vehicles/{car}/drives/7/purge");
    // A confirmation that does not match stops the purge after the access check.
    let body = json!({ "confirm_id": 8, "positions": "detach" });
    assert_eq!(
        send(&app, "POST", &uri, &user, Some(body.clone())).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(&app, "POST", &uri, &admin, Some(body)).await,
        StatusCode::BAD_REQUEST
    );
}
