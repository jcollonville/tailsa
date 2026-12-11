// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! The JSON API contract used by Tailsa: `/api/v1/info`, `/api/v1/me`,
//! `/api/v1/vehicles/{id}/summary`, the generated OpenAPI document, and the
//! browser session accepted on read-only API routes.

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::Value;
use tower::ServiceExt;

use crate::app::{AppState, test_state};
use crate::crypto::sha256_hex;
use crate::http::router;
use crate::test_util::TestDb;

pub(super) const SESSION: &str = "__Host-tl_session";

pub(super) async fn call(
    state: &AppState,
    uri: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let mut builder = Request::builder().uri(uri);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let response = router(state.clone())
        .oneshot(builder.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, json)
}

pub(super) async fn user(db: &TestDb, name: &str, role: &str, ready: bool) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO users (username, password_hash, role, must_change_password, totp_enabled)
         VALUES ($1, 'x', $2, $3, $4) RETURNING id",
    )
    .bind(name)
    .bind(role)
    .bind(!ready)
    .bind(ready)
    .fetch_one(&db.pool)
    .await
    .unwrap()
}

pub(super) async fn session(db: &TestDb, user_id: i64) -> String {
    let raw = format!("session-{user_id}-{}", sha256_hex(&user_id.to_string()));
    sqlx::query(
        "INSERT INTO sessions (id_hash, user_id, expires_at, ip)
         VALUES ($1, $2, now() + interval '1 hour', '127.0.0.1')",
    )
    .bind(sha256_hex(&raw))
    .bind(user_id)
    .execute(&db.pool)
    .await
    .unwrap();
    format!("{SESSION}={raw}")
}

pub(super) async fn vehicle(db: &TestDb, vin: &str, name: &str) -> i64 {
    sqlx::query_scalar("INSERT INTO vehicles (vin, name) VALUES ($1, $2) RETURNING id")
        .bind(vin)
        .bind(name)
        .fetch_one(&db.pool)
        .await
        .unwrap()
}

async fn token(db: &TestDb) -> String {
    let raw = "tl_contract-token".to_owned();
    sqlx::query("INSERT INTO api_tokens (name, token_hash) VALUES ('contract', $1)")
        .bind(sha256_hex(&raw))
        .execute(&db.pool)
        .await
        .unwrap();
    format!("Bearer {raw}")
}

#[tokio::test]
async fn info_needs_a_credential_and_reports_versions() {
    let Some(db) = TestDb::migrated("contract_info").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let (status, _) = call(&state, "/api/v1/info", &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let bearer = token(&db).await;
    let (status, body) = call(&state, "/api/v1/info", &[("authorization", &bearer)]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["api_version"], 2);
    assert_eq!(body["api_minor"], super::contract::API_MINOR);
    assert_eq!(body["server_version"], env!("CARGO_PKG_VERSION"));
    assert!(body["server_revision"].is_string(), "{body}");
    // The logger no longer embeds Tailsa: `/api/v1/info` has no `web` build.
    assert!(body.get("web").is_none(), "{body}");
}

#[tokio::test]
async fn a_ready_browser_session_reads_the_api() {
    let Some(db) = TestDb::migrated("contract_session").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let id = vehicle(&db, "5YJ3E1EA7KF000101", "Bleue").await;
    let admin = user(&db, "jean", "admin", true).await;
    let cookie = session(&db, admin).await;
    let (status, body) = call(&state, "/api/v1/vehicles", &[("cookie", &cookie)]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body[0]["id"], id);
    let (status, _) = call(&state, "/api/v1/info", &[("cookie", &cookie)]).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn a_session_that_still_needs_setup_cannot_read_the_api() {
    let Some(db) = TestDb::migrated("contract_setup").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    vehicle(&db, "5YJ3E1EA7KF000102", "Bleue").await;
    let pending = user(&db, "nouveau", "admin", false).await;
    let cookie = session(&db, pending).await;
    let (status, _) = call(&state, "/api/v1/vehicles", &[("cookie", &cookie)]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn an_unknown_session_cookie_is_rejected() {
    let Some(db) = TestDb::migrated("contract_unknown").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let cookie = format!("{SESSION}=not-a-session");
    let (status, _) = call(&state, "/api/v1/vehicles", &[("cookie", &cookie)]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_user_session_only_sees_granted_vehicles() {
    let Some(db) = TestDb::migrated("contract_scope").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let mine = vehicle(&db, "5YJ3E1EA7KF000103", "Mienne").await;
    let other = vehicle(&db, "5YJ3E1EA7KF000104", "Autre").await;
    let member = user(&db, "marie", "user", true).await;
    sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, 'viewer')")
        .bind(member)
        .bind(mine)
        .execute(&db.pool)
        .await
        .unwrap();
    let cookie = session(&db, member).await;
    let (status, body) = call(&state, "/api/v1/vehicles", &[("cookie", &cookie)]).await;
    assert_eq!(status, StatusCode::OK);
    let ids: Vec<i64> = body
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![mine]);
    let (status, _) = call(
        &state,
        &format!("/api/v1/vehicles/{other}/summary"),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn me_reports_the_signed_in_user_and_a_csrf_token() {
    let Some(db) = TestDb::migrated("contract_me").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let admin = user(&db, "jean", "admin", true).await;
    let cookie = session(&db, admin).await;
    let response = router(state.clone())
        .oneshot(
            Request::builder()
                .uri("/api/v1/me")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    let set_cookie = response
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["username"], "jean");
    assert_eq!(body["admin"], true);
    let csrf = body["csrf"].as_str().unwrap();
    assert!(csrf.len() >= 32, "{body}");
    assert!(
        set_cookie.starts_with(&format!("tl_csrf={csrf};")),
        "{set_cookie}"
    );

    let bearer = token(&db).await;
    let (status, _) = call(&state, "/api/v1/me", &[("authorization", &bearer)]).await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "tokens have no user session"
    );
}

#[tokio::test]
async fn summary_describes_the_car_for_the_overview() {
    let Some(db) = TestDb::migrated("contract_summary").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let id = vehicle(&db, "5YJ3E1EA7KF000105", "Bleue").await;
    sqlx::query(
        "INSERT INTO vehicle_state (vehicle_id, activity, battery_level, charge_limit_soc, rated_range_km, locked)
         VALUES ($1, 'online', 71, 80, 349, true)",
    )
    .bind(id)
    .execute(&db.pool)
    .await
    .unwrap();
    let bearer = token(&db).await;
    let (status, body) = call(
        &state,
        &format!("/api/v1/vehicles/{id}/summary"),
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["id"], id);
    assert_eq!(body["name"], "Bleue");
    assert_eq!(body["status"], "parked");
    assert_eq!(body["battery_pct"], 71.0);
    assert_eq!(body["limit_pct"], 80.0);
    assert_eq!(body["range_km"], 349.0);
    assert_eq!(body["live"]["locked"], true);
    assert_eq!(body["live"]["data_source"], "polling");
    assert!(body["mini_map"].is_object());
    assert!(body["mini_map"].get("label").is_none(), "{body}");
    assert_eq!(body["month"]["drives"], 0);
    assert_eq!(body["month"]["distance_km"], 0.0);
    assert_eq!(
        body["image_url"],
        format!("/api/v1/vehicles/{id}/car.png?v=placeholder")
    );
    // Values and codes only: no sentence leaves the server.
    for word in ["Garée", "Portes", "Verrouill", "\u{202f}km"] {
        assert!(!body.to_string().contains(word), "{word}: {body}");
    }
    assert!(body["last_drive"].is_null());
}

#[tokio::test]
async fn summary_exposes_the_tyre_detail_beside_the_pressures() {
    let Some(db) = TestDb::migrated("contract_summary_tyres").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let id = vehicle(&db, "5YJ3E1EA7KF000106", "Verte").await;
    sqlx::query(
        "INSERT INTO vehicle_state (
            vehicle_id, activity, tpms_pressure_fl, tpms_pressure_fr, tpms_pressure_rl, tpms_pressure_rr,
            tpms_last_seen_fl, tpms_last_seen_fr, tpms_last_seen_rl, tpms_last_seen_rr,
            tpms_soft_warning_fl, tpms_soft_warning_fr, tpms_hard_warning_rl,
            tpms_rcp_front_bar, tpms_rcp_rear_bar
         ) VALUES (
            $1, 'online', 2.4, 2.9, 2.9, 2.9,
            '2026-12-08T09:00:00Z', '2026-12-08T09:01:00Z', NULL, '2026-12-08T09:03:00Z',
            true, false, true,
            2.9, 3.1
         )",
    )
    .bind(id)
    .execute(&db.pool)
    .await
    .unwrap();
    let bearer = token(&db).await;
    let (status, body) = call(
        &state,
        &format!("/api/v1/vehicles/{id}/summary"),
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // The pressures keep their place and shape.
    assert_eq!(body["live"]["tyres_bar"]["front_left"], 2.4);
    let detail = &body["live"]["tyres_detail"];
    assert_eq!(detail["front_left"]["last_seen_at"], "2026-12-08T09:00:00Z");
    assert_eq!(detail["front_left"]["soft_warning"], true);
    assert_eq!(detail["front_left"]["hard_warning"], Value::Null);
    assert_eq!(detail["front_right"]["soft_warning"], false);
    assert_eq!(detail["rear_left"]["last_seen_at"], Value::Null);
    assert_eq!(detail["rear_left"]["hard_warning"], true);
    assert_eq!(detail["rear_right"]["last_seen_at"], "2026-12-08T09:03:00Z");
    assert_eq!(detail["recommended_front_bar"], 2.9);
    assert_eq!(detail["recommended_rear_bar"], 3.1);
}

#[tokio::test]
async fn summary_has_no_tyre_detail_until_the_car_reports_one() {
    let Some(db) = TestDb::migrated("contract_summary_no_tyres").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let id = vehicle(&db, "5YJ3E1EA7KF000107", "Grise").await;
    sqlx::query(
        "INSERT INTO vehicle_state (vehicle_id, activity, tpms_pressure_fl) VALUES ($1, 'online', 2.9)",
    )
    .bind(id)
    .execute(&db.pool)
    .await
    .unwrap();
    let bearer = token(&db).await;
    let (status, body) = call(
        &state,
        &format!("/api/v1/vehicles/{id}/summary"),
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["live"]["tyres_bar"]["front_left"], 2.9);
    assert_eq!(body["live"]["tyres_detail"], Value::Null);
}

#[test]
fn info_reports_the_api_version_and_minor_the_openapi_document_declares() {
    let info = serde_json::to_value(super::contract::InfoJson::current()).unwrap();
    assert_eq!(info["api_version"], super::contract::API_VERSION);
    assert_eq!(info["api_minor"], super::contract::API_MINOR);
    let doc: Value = serde_json::from_str(&super::contract::doc::openapi_json()).unwrap();
    let declared = format!(
        "{}.{}.0",
        super::contract::API_VERSION,
        super::contract::API_MINOR
    );
    assert_eq!(doc["info"]["version"], declared);
    assert!(
        doc["components"]["schemas"]["InfoJson"]["properties"]["api_minor"].is_object(),
        "api_minor must be part of the contract"
    );
}

#[test]
fn committed_openapi_json_matches_the_code() {
    let generated = super::contract::doc::openapi_json();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/openapi.json");
    if std::env::var_os("UPDATE_OPENAPI").is_some() {
        std::fs::write(path, &generated).unwrap();
    }
    let committed = std::fs::read_to_string(path).unwrap_or_default();
    assert!(
        committed == generated,
        "server/openapi.json is stale: run `UPDATE_OPENAPI=1 cargo test -p tailsa-server committed_openapi_json` and commit it"
    );
}

#[test]
fn openapi_documents_every_read_route_tailsa_uses() {
    let doc: Value = serde_json::from_str(&super::contract::doc::openapi_json()).unwrap();
    for path in [
        "/api/v1/info",
        "/api/v1/me",
        "/api/v1/vehicles",
        "/api/v1/vehicles/{id}",
        "/api/v1/vehicles/{id}/state",
        "/api/v1/vehicles/{id}/summary",
        "/api/v1/vehicles/{id}/stats/series",
        "/api/v1/vehicles/{id}/stats/consumption_by_temp",
        "/api/v1/drives",
        "/api/v1/drives/{id}",
        "/api/v1/charges",
        "/api/v1/charges/{id}",
        "/api/v1/stats",
        "/api/v1/geofences",
        "/api/v1/fleet/usage",
        "/api/v1/setup",
    ] {
        assert!(doc["paths"][path]["get"].is_object(), "missing GET {path}");
    }
    assert!(doc["paths"]["/api/v1/setup"]["post"].is_object());
    assert!(doc["components"]["securitySchemes"]["bearer"].is_object());
    assert!(doc["components"]["securitySchemes"]["session"].is_object());
}

/// Prod 22:46: activity offline, charging_state Stopped, plugged in, legacy StartAt without a
/// time, one app schedule starting at 02:00.
#[tokio::test]
async fn summary_gives_the_app_schedule_start_to_a_plugged_car_shown_offline() {
    let Some(db) = TestDb::migrated("contract_summary_plugged_offline").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let vin = "5YJ3E1EA7KF000106";
    let id = vehicle(&db, vin, "Bleue").await;
    sqlx::query(
        "INSERT INTO vehicle_state (vehicle_id, activity, charging_state, plugged_in,
             scheduled_charging_mode, scheduled_charging_start_time)
         VALUES ($1, 'offline', 'Stopped', true, 'StartAt', NULL)",
    )
    .bind(id)
    .execute(&db.pool)
    .await
    .unwrap();
    let window =
        crate::charge_schedule::ChargeWindow::from_schedule(&tesla_fleet_api::ChargeSchedule {
            days_of_week: Some(127),
            enabled: true,
            start_enabled: true,
            start_time: Some(120),
            ..tesla_fleet_api::ChargeSchedule::default()
        })
        .unwrap();
    let runtime = crate::persist::load_runtime(&db.pool, id, vin)
        .await
        .unwrap();
    let slot = std::sync::Arc::new(tokio::sync::Mutex::new(runtime));
    slot.lock().await.charge_book.record(
        crate::charge_schedule::ScheduleRead {
            total: 1,
            enabled: 1,
            windows: vec![window],
        },
        tokio::time::Instant::now(),
    );
    state
        .inner
        .archive
        .runtimes
        .lock()
        .await
        .insert(vin.to_owned(), slot);

    let bearer = token(&db).await;
    let (status, body) = call(
        &state,
        &format!("/api/v1/vehicles/{id}/summary"),
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // The displayed status keeps its priority.
    assert_eq!(body["status"], "offline");
    assert_eq!(body["schedule"]["charge"], true, "{body}");
    assert_eq!(body["schedule"]["charge_minute"], 120, "{body}");
    assert_eq!(body["schedule"]["plugged_idle"], true, "{body}");
}

/// The summary carries the next planned start as an instant with its day, beside `charge_minute`.
#[tokio::test]
async fn summary_gives_the_next_planned_charge_start_as_an_instant() {
    let Some(db) = TestDb::migrated("contract_summary_charge_at").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let vin = "5YJ3E1EA7KF000107";
    let id = vehicle(&db, vin, "Bleue").await;
    sqlx::query(
        "INSERT INTO vehicle_state (vehicle_id, activity, charging_state, plugged_in,
             scheduled_charging_mode, scheduled_charging_start_time)
         VALUES ($1, 'offline', 'Stopped', true, 'StartAt', NULL)",
    )
    .bind(id)
    .execute(&db.pool)
    .await
    .unwrap();
    let window =
        crate::charge_schedule::ChargeWindow::from_schedule(&tesla_fleet_api::ChargeSchedule {
            days_of_week: Some(127),
            enabled: true,
            start_enabled: true,
            start_time: Some(120),
            ..tesla_fleet_api::ChargeSchedule::default()
        })
        .unwrap();
    let runtime = crate::persist::load_runtime(&db.pool, id, vin)
        .await
        .unwrap();
    let slot = std::sync::Arc::new(tokio::sync::Mutex::new(runtime));
    slot.lock().await.charge_book.record(
        crate::charge_schedule::ScheduleRead {
            total: 1,
            enabled: 1,
            windows: vec![window],
        },
        tokio::time::Instant::now(),
    );
    state
        .inner
        .archive
        .runtimes
        .lock()
        .await
        .insert(vin.to_owned(), slot);
    let bearer = token(&db).await;
    let (status, body) = call(
        &state,
        &format!("/api/v1/vehicles/{id}/summary"),
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["schedule"]["charge_minute"], 120, "{body}");
    let at = body["schedule"]["charge_at"].as_str().expect("charge_at");
    let parsed = chrono::DateTime::parse_from_rfc3339(at).expect("RFC 3339");
    assert!(
        parsed > chrono::Utc::now() - chrono::Duration::minutes(1),
        "{at}"
    );
    assert!(
        parsed < chrono::Utc::now() + chrono::Duration::days(8),
        "{at}"
    );
    let zone: chrono_tz::Tz = body["schedule"]["charge_zone"]
        .as_str()
        .expect("charge_zone")
        .parse()
        .unwrap();
    use chrono::Timelike;
    let local = parsed.with_timezone(&zone);
    assert_eq!((local.hour(), local.minute()), (2, 0), "{at}");
}
