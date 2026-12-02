// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Tailsa parity: `?next=` after sign-in, the session WebSocket, list
//! filters through the API and the session-only JSON writes.

use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::contract_tests::{call, session, user, vehicle};
use crate::app::{AppState, test_state};
use crate::test_util::TestDb;

const ORIGIN: &str = "http://127.0.0.1:4000";
const CSRF: &str = "csrf-parity-token";

struct Reply {
    status: StatusCode,
    location: Option<String>,
    body: String,
}

async fn send(
    state: &AppState,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
) -> Reply {
    let mut builder = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let request = builder
        .body(body.map_or_else(Body::empty, Body::from))
        .unwrap();
    let response = super::router(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let location = response
        .headers()
        .get(header::LOCATION)
        .map(|value| value.to_str().unwrap().to_owned());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    Reply {
        status,
        location,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    }
}

/// A same-origin JSON write from a signed-in page, with the CSRF echo.
async fn write(state: &AppState, method: Method, uri: &str, cookie: &str, body: Value) -> Reply {
    let cookies = format!("{cookie}; tl_csrf={CSRF}");
    send(
        state,
        method,
        uri,
        &[
            ("cookie", &cookies),
            ("x-csrf-token", CSRF),
            ("origin", ORIGIN),
            ("sec-fetch-site", "same-origin"),
            ("content-type", "application/json"),
        ],
        Some(body.to_string()),
    )
    .await
}

async fn drive(db: &TestDb, vehicle_id: i64, start: &str, minutes: i32, km: f64) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO drives (vehicle_id, start_at, end_at, distance_km, duration_s, energy_used_kwh, source)
         VALUES ($1, $2::timestamptz, $2::timestamptz + make_interval(mins => $3), $4, $3 * 60, $4 * 0.15, 'poll')
         RETURNING id",
    )
    .bind(vehicle_id)
    .bind(start)
    .bind(minutes)
    .bind(km)
    .fetch_one(&db.pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn sign_in_returns_to_a_tailsa_path_only() {
    let Some(db) = TestDb::migrated("parity_next").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let actor = user(&db, "root", "admin", true).await;
    crate::identity::create_user(&db.pool, actor, "demo", "correct horse battery", "user")
        .await
        .unwrap();
    let login = |next: &str| {
        format!(
            "csrf={CSRF}&username=demo&password=correct+horse+battery&totp=&next={}",
            url::form_urlencoded::byte_serialize(next.as_bytes()).collect::<String>()
        )
    };
    let cookies = format!("tl_csrf={CSRF}");
    let headers = [
        ("cookie", cookies.as_str()),
        ("origin", ORIGIN),
        ("content-type", "application/x-www-form-urlencoded"),
    ];
    let ok = send(
        &state,
        Method::POST,
        "/",
        &headers,
        Some(login("/app/v/3/drives?page=2")),
    )
    .await;
    assert!(ok.status.is_redirection(), "{}", ok.body);
    assert_eq!(ok.location.as_deref(), Some("/app/v/3/drives?page=2"));
    for bad in [
        "//evil.example/",
        "https://evil.example/app/",
        "/app/../security",
        "/v/3",
    ] {
        let reply = send(&state, Method::POST, "/", &headers, Some(login(bad))).await;
        assert_eq!(reply.location.as_deref(), Some("/"), "{bad}");
    }

    let page = send(&state, Method::GET, "/?next=%2Fapp%2Fv%2F3", &[], None).await;
    assert!(
        page.body.contains(r#"name="next" value="/app/v/3""#),
        "{}",
        page.body
    );
    let page = send(&state, Method::GET, "/?next=%2F%2Fevil.example", &[], None).await;
    assert!(!page.body.contains(r#"name="next""#));

    let cookie = session(&db, actor).await;
    let signed = send(
        &state,
        Method::GET,
        "/?next=%2Fapp%2F",
        &[("cookie", &cookie)],
        None,
    )
    .await;
    assert_eq!(signed.location.as_deref(), Some("/app/"));
}

#[tokio::test]
async fn the_websocket_accepts_a_session_only_from_this_origin() {
    let Some(db) = TestDb::migrated("parity_ws").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let admin = user(&db, "jean", "admin", true).await;
    let cookie = session(&db, admin).await;
    let upgrade = [
        ("connection", "upgrade"),
        ("upgrade", "websocket"),
        ("sec-websocket-version", "13"),
        ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ=="),
    ];
    let with = |extra: &[(&'static str, &'static str)]| {
        let mut headers: Vec<(&str, String)> =
            upgrade.iter().map(|(k, v)| (*k, (*v).to_owned())).collect();
        headers.push(("cookie", cookie.clone()));
        for (k, v) in extra {
            headers.push((k, (*v).to_owned()));
        }
        headers
    };
    for (extra, expected) in [
        (vec![], StatusCode::FORBIDDEN),
        (
            vec![("origin", "https://evil.example")],
            StatusCode::FORBIDDEN,
        ),
        (vec![("origin", "null")], StatusCode::FORBIDDEN),
    ] {
        let headers = with(&extra);
        let borrowed: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let reply = send(&state, Method::GET, "/api/v1/ws", &borrowed, None).await;
        assert_eq!(reply.status, expected, "{extra:?}");
    }
    let headers = with(&[("origin", ORIGIN)]);
    let borrowed: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let reply = send(&state, Method::GET, "/api/v1/ws", &borrowed, None).await;
    assert_ne!(reply.status, StatusCode::FORBIDDEN);
    assert_ne!(reply.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn lists_filter_sort_and_page_like_the_console() {
    let Some(db) = TestDb::migrated("parity_lists").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = vehicle(&db, "TESTVIN0000000201", "Essai").await;
    let admin = user(&db, "jean", "admin", true).await;
    let cookie = session(&db, admin).await;
    for day in 1..=55 {
        drive(
            &db,
            car,
            &format!("2026-10-{:02}T08:00:00Z", (day % 28) + 1),
            20,
            f64::from(day),
        )
        .await;
    }
    let (status, body) = call(
        &state,
        &format!("/api/v1/vehicles/{car}/drives?min_km=50&sort=distance"),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 6);
    assert_eq!(items[0]["distance_km"], 55.0);
    assert!(
        items[0]["outside_temp_avg_c"].is_null(),
        "listed, null when not measured"
    );
    assert!(body["next"].is_null());
    assert_eq!(body["totals"][0]["label"], "Trajets");

    sqlx::query("UPDATE drives SET outside_temp_avg_c = 4.2 WHERE vehicle_id = $1")
        .bind(car)
        .execute(&db.pool)
        .await
        .unwrap();
    let (_, first) = call(
        &state,
        &format!("/api/v1/vehicles/{car}/drives"),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(first["items"].as_array().unwrap().len(), 50);
    assert_eq!(first["items"][0]["outside_temp_avg_c"], 4.2);
    let next = &first["next"];
    let before = url::form_urlencoded::byte_serialize(next["before"].as_str().unwrap().as_bytes())
        .collect::<String>();
    let (_, second) = call(
        &state,
        &format!(
            "/api/v1/vehicles/{car}/drives?before={before}&before_id={}",
            next["before_id"]
        ),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(second["items"].as_array().unwrap().len(), 5);

    let (status, _) = call(
        &state,
        &format!("/api/v1/vehicles/{car}/drives/split-candidates"),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = call(
        &state,
        &format!("/api/v1/vehicles/{car}/stats/quality"),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["drives_without_energy"], 0);
}

#[tokio::test]
async fn writes_need_a_session_csrf_and_a_visible_vehicle() {
    let Some(db) = TestDb::migrated("parity_writes").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let mine = vehicle(&db, "TESTVIN0000000301", "Mienne").await;
    let other = vehicle(&db, "TESTVIN0000000302", "Autre").await;
    let owner = user(&db, "demo", "user", true).await;
    sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, 'owner')")
        .bind(owner)
        .bind(mine)
        .execute(&db.pool)
        .await
        .unwrap();
    let cookie = session(&db, owner).await;
    let id = drive(&db, mine, "2026-11-02T08:00:00Z", 30, 20.0).await;
    let theirs = drive(&db, other, "2026-11-02T09:00:00Z", 30, 20.0).await;
    let uri = format!("/api/v1/vehicles/{mine}/drives/{id}");

    // No CSRF echo.
    let cookies = format!("{cookie}; tl_csrf={CSRF}");
    let reply = send(
        &state,
        Method::PATCH,
        &uri,
        &[
            ("cookie", &cookies),
            ("origin", ORIGIN),
            ("content-type", "application/json"),
        ],
        Some(json!({"note": "x"}).to_string()),
    )
    .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);

    // A read token cannot write.
    let raw = "tl_parity-token";
    sqlx::query("INSERT INTO api_tokens (name, token_hash) VALUES ('parity', $1)")
        .bind(crate::crypto::sha256_hex(raw))
        .execute(&db.pool)
        .await
        .unwrap();
    let bearer = format!("Bearer {raw}");
    let reply = send(
        &state,
        Method::PATCH,
        &uri,
        &[
            ("authorization", &bearer),
            ("origin", ORIGIN),
            ("content-type", "application/json"),
        ],
        Some(json!({"note": "x"}).to_string()),
    )
    .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);

    // The session edits its own drive.
    let reply = write(
        &state,
        Method::PATCH,
        &uri,
        &cookie,
        json!({"note": "Vers le bureau", "tag": "travail"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let (_, detail) = call(
        &state,
        &format!("/api/v1/drives/{id}"),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(detail["note"], "Vers le bureau");
    assert_eq!(detail["tag"], "travail");
    assert_eq!(detail["source"], "poll");

    // Not someone else's.
    let reply = write(
        &state,
        Method::PATCH,
        &format!("/api/v1/vehicles/{other}/drives/{theirs}"),
        &cookie,
        json!({"note": "x"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);

    // Domain refusals come back as 422 with the reason.
    let reply = write(
        &state,
        Method::POST,
        &format!("{uri}/split"),
        &cookie,
        json!({"at": "2020-01-01T00:00:00Z"}),
    )
    .await;
    assert_eq!(
        reply.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{}",
        reply.body
    );
    assert!(reply.body.contains("split"), "{}", reply.body);

    // Purge needs admin + sudo.
    let reply = write(
        &state,
        Method::POST,
        &format!("{uri}/purge"),
        &cookie,
        json!({"confirm_id": id, "positions": "detach"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);

    // Trash then restore.
    let reply = write(
        &state,
        Method::POST,
        &format!("{uri}/trash"),
        &cookie,
        json!({}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let reply = write(
        &state,
        Method::POST,
        &format!("{uri}/restore"),
        &cookie,
        json!({}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);

    // Manual charge, then edit and trash it.
    let reply = write(
        &state,
        Method::POST,
        &format!("/api/v1/vehicles/{mine}/charges"),
        &cookie,
        json!({"start": "2026-11-03T20:00:00Z", "end": "2026-11-03T22:00:00Z", "cost": 4.5, "note": "borne"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::CREATED, "{}", reply.body);
    let charge: Value = serde_json::from_str(&reply.body).unwrap();
    let charge_id = charge["id"].as_i64().unwrap();
    let reply = write(
        &state,
        Method::PATCH,
        &format!("/api/v1/vehicles/{mine}/charges/{charge_id}"),
        &cookie,
        json!({"cost": -1}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    let reply = write(
        &state,
        Method::PATCH,
        &format!("/api/v1/vehicles/{mine}/charges/{charge_id}"),
        &cookie,
        json!({"cost": 5.0, "is_dc": false}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let reply = write(
        &state,
        Method::POST,
        &format!("/api/v1/vehicles/{mine}/charges/{charge_id}/trash"),
        &cookie,
        json!({}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let (status, _) = call(
        &state,
        &format!("/api/v1/charges/{charge_id}"),
        &[("cookie", &cookie)],
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let reply = write(
        &state,
        Method::POST,
        &format!("/api/v1/vehicles/{mine}/recompute"),
        &cookie,
        json!({}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
}

#[tokio::test]
async fn admin_screens_keep_the_console_permissions() {
    let Some(db) = TestDb::migrated("parity_admin").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = vehicle(&db, "TESTVIN0000000401", "Essai").await;
    let plain = user(&db, "lecteur", "user", true).await;
    sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, 'viewer')")
        .bind(plain)
        .bind(car)
        .execute(&db.pool)
        .await
        .unwrap();
    let boss = user(&db, "patron", "admin", true).await;
    let reader = session(&db, plain).await;
    let admin = session(&db, boss).await;

    // Anyone signed in reads the three screens; a token does not.
    let (status, settings) = call(&state, "/api/v1/settings", &[("cookie", &reader)]).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        settings["rows"]
            .as_array()
            .is_some_and(|rows| !rows.is_empty())
    );
    assert_eq!(settings["editable"], json!([]));
    let (status, system) = call(&state, "/api/v1/system", &[("cookie", &reader)]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(system["admin"], false);
    assert!(system["fleet"]["daily_cap"].is_string());
    let (status, connection) = call(
        &state,
        &format!("/api/v1/connection?vehicle_id={car}"),
        &[("cookie", &reader)],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        connection["steps"]
            .as_array()
            .is_some_and(|steps| !steps.is_empty())
    );
    let raw = "tl_parity-admin";
    sqlx::query("INSERT INTO api_tokens (name, token_hash) VALUES ('admin', $1)")
        .bind(crate::crypto::sha256_hex(raw))
        .execute(&db.pool)
        .await
        .unwrap();
    let bearer = format!("Bearer {raw}");
    let (status, _) = call(&state, "/api/v1/settings", &[("authorization", &bearer)]).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Changing a setting needs an admin; bad values come back as 422.
    let uri = "/api/v1/settings/POLL_PARKED_SECS";
    let reply = write(&state, Method::PUT, uri, &reader, json!({"value": "120"})).await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    let reply = write(&state, Method::PUT, uri, &admin, json!({"value": "abc"})).await;
    assert_eq!(
        reply.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{}",
        reply.body
    );
    let reply = write(&state, Method::PUT, uri, &admin, json!({"value": "120"})).await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let reply = write(
        &state,
        Method::PUT,
        "/api/v1/settings/DATABASE_URL",
        &admin,
        json!({"value": "x"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
    let (_, settings) = call(&state, "/api/v1/settings", &[("cookie", &admin)]).await;
    assert!(settings["editable"].as_array().is_some_and(|rows| {
        rows.iter()
            .any(|row| row["key"] == "POLL_PARKED_SECS" && row["kind"] == "integer")
    }));

    // Accounts and vehicle deletion need sudo, like the console.
    let reply = write(
        &state,
        Method::POST,
        "/api/v1/accounts",
        &admin,
        json!({"label": "Second"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    let reply = write(
        &state,
        Method::POST,
        &format!("/api/v1/vehicles/{car}/delete"),
        &admin,
        json!({"confirm": "Essai"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    sqlx::query("UPDATE sessions SET sudo_until = now() + interval '5 minutes' WHERE user_id = $1")
        .bind(boss)
        .execute(&db.pool)
        .await
        .unwrap();
    let reply = write(
        &state,
        Method::POST,
        "/api/v1/accounts",
        &admin,
        json!({"label": "Second"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::CREATED, "{}", reply.body);

    // The typed name must match before anything is deleted.
    let reply = write(
        &state,
        Method::POST,
        &format!("/api/v1/vehicles/{car}/delete"),
        &admin,
        json!({"confirm": "Autre"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(reply.body.contains("ne correspond pas"), "{}", reply.body);
    let reply = write(
        &state,
        Method::POST,
        &format!("/api/v1/vehicles/{car}/delete"),
        &admin,
        json!({"confirm": "Essai"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);

    // Fleet disconnect asks for the typed word first.
    let reply = write(
        &state,
        Method::POST,
        "/api/v1/connection/disconnect",
        &reader,
        json!({"confirm": "oui"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn a_patch_keeps_the_fields_it_does_not_name() {
    let Some(db) = TestDb::migrated("parity_patch").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = vehicle(&db, "TESTVIN0000000501", "Essai").await;
    let owner = user(&db, "patcher", "admin", true).await;
    let cookie = session(&db, owner).await;
    let place: i64 = sqlx::query_scalar(
        "INSERT INTO geofences (name, latitude, longitude, radius_m) VALUES ('Lieu test', 0.5, 0.5, 50) RETURNING id",
    )
    .fetch_one(&db.pool)
    .await
    .unwrap();
    let id = drive(&db, car, "2026-11-03T08:00:00Z", 20, 10.0).await;
    sqlx::query("UPDATE drives SET start_geofence_id = $2, tag = 'perso' WHERE id = $1")
        .bind(id)
        .bind(place)
        .execute(&db.pool)
        .await
        .unwrap();
    let uri = format!("/api/v1/vehicles/{car}/drives/{id}");
    let reply = write(
        &state,
        Method::PATCH,
        &uri,
        &cookie,
        json!({"note": "Seulement la note"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let kept: (Option<i64>, Option<String>, Option<String>) =
        sqlx::query_as("SELECT start_geofence_id, tag, note FROM drives WHERE id = $1")
            .bind(id)
            .fetch_one(&db.pool)
            .await
            .unwrap();
    assert_eq!(
        kept,
        (
            Some(place),
            Some("perso".to_owned()),
            Some("Seulement la note".to_owned())
        )
    );
    // null clears a field.
    let reply = write(&state, Method::PATCH, &uri, &cookie, json!({"tag": null})).await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let tag: Option<String> = sqlx::query_scalar("SELECT tag FROM drives WHERE id = $1")
        .bind(id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(tag, None);

    let charge: i64 = sqlx::query_scalar(
        "INSERT INTO charges (vehicle_id, start_at, end_at, source, cost, is_dc, geofence_id)
         VALUES ($1, '2026-11-03T20:00:00Z', '2026-11-03T22:00:00Z', 'poll', 4.5, true, $2) RETURNING id",
    )
    .bind(car)
    .bind(place)
    .fetch_one(&db.pool)
    .await
    .unwrap();
    let uri = format!("/api/v1/vehicles/{car}/charges/{charge}");
    let reply = write(
        &state,
        Method::PATCH,
        &uri,
        &cookie,
        json!({"note": "Borne lente"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let kept: (Option<f64>, Option<bool>, Option<i64>) =
        sqlx::query_as("SELECT cost, is_dc, geofence_id FROM charges WHERE id = $1")
            .bind(charge)
            .fetch_one(&db.pool)
            .await
            .unwrap();
    assert_eq!(kept, (Some(4.5), Some(true), Some(place)));
    let reply = write(&state, Method::PATCH, &uri, &cookie, json!({"cost": null})).await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.body);
    let cost: Option<f64> = sqlx::query_scalar("SELECT cost FROM charges WHERE id = $1")
        .bind(charge)
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(cost, None);
}

async fn car_with_wheels(db: &TestDb, vin: &str, model: &str, wheel_type: Option<&str>) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO vehicles (vin, name, model, exterior_color, wheel_type)
         VALUES ($1, 'Roues', $2, 'PearlWhite', $3) RETURNING id",
    )
    .bind(vin)
    .bind(model)
    .bind(wheel_type)
    .fetch_one(&db.pool)
    .await
    .unwrap()
}

fn codes(options: &Value) -> Vec<&str> {
    options
        .as_array()
        .unwrap()
        .iter()
        .map(|option| option["code"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn wheel_options_follow_the_body_and_name_the_automatic_wheel() {
    let Some(db) = TestDb::migrated("parity_wheels_list").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let y = car_with_wheels(
        &db,
        "TESTVIN0000000501",
        "modely",
        Some("Apollo19MetallicShadow"),
    )
    .await;
    let x = car_with_wheels(&db, "TESTVIN0000000502", "modelx", None).await;
    let truck = car_with_wheels(&db, "TESTVIN0000000503", "cybertruck", None).await;
    let unknown = car_with_wheels(&db, "TESTVIN0000000504", "mystery", None).await;
    let reader = session(&db, user(&db, "lecteur", "user", true).await).await;
    let admin = session(&db, user(&db, "patron", "admin", true).await).await;
    for car in [y, x, truck, unknown] {
        sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) SELECT id, $1, 'viewer' FROM users WHERE username = 'lecteur'")
            .bind(car)
            .execute(&db.pool)
            .await
            .unwrap();
    }

    let (status, wheels) = call(
        &state,
        &format!("/api/v1/vehicles/{y}/wheels"),
        &[("cookie", &reader)],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{wheels}");
    assert_eq!(wheels["selected"], Value::Null);
    assert_eq!(
        wheels["auto_label"],
        "Automatique (d'après la voiture : Gemini 19 pouces)"
    );
    assert_eq!(wheels["auto_wheel"], "WY19B");
    assert_eq!(wheels["can_edit"], false);
    assert_eq!(
        codes(&wheels["options"]),
        ["WY18B", "WY19B", "WY19P", "WY20P", "WY21P"],
        "the dark Gemini needs a render service that can draw it"
    );
    assert!(
        wheels["options"][3]["label"]
            .as_str()
            .unwrap()
            .contains("Induction 20")
    );

    let (_, wheels) = call(
        &state,
        &format!("/api/v1/vehicles/{y}/wheels"),
        &[("cookie", &admin)],
    )
    .await;
    assert_eq!(wheels["can_edit"], true);
    let (_, wheels) = call(
        &state,
        &format!("/api/v1/vehicles/{x}/wheels"),
        &[("cookie", &admin)],
    )
    .await;
    assert_eq!(codes(&wheels["options"]), ["WT20", "WTSC", "WT22", "WTUT"]);
    for none in [truck, unknown] {
        let (status, wheels) = call(
            &state,
            &format!("/api/v1/vehicles/{none}/wheels"),
            &[("cookie", &admin)],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(wheels["options"], json!([]));
        assert_eq!(wheels["auto_wheel"], Value::Null);
    }
    let (status, _) = call(
        &state,
        "/api/v1/vehicles/999999/wheels",
        &[("cookie", &admin)],
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(&state, &format!("/api/v1/vehicles/{y}/wheels"), &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn an_admin_saves_clears_and_cannot_store_a_foreign_wheel() {
    let Some(db) = TestDb::migrated("parity_wheels_save").await else {
        return;
    };
    let renders = crate::http::CarRenders::new(true, "http://127.0.0.1:9".to_owned(), None);
    let state = crate::app::test_state_renders(db.pool.clone(), renders).await;
    let car = car_with_wheels(
        &db,
        "TESTVIN0000000511",
        "modely",
        Some("Apollo19MetallicShadow"),
    )
    .await;
    let other = car_with_wheels(
        &db,
        "TESTVIN0000000512",
        "modely",
        Some("Apollo19MetallicShadow"),
    )
    .await;
    let boss = user(&db, "patron", "admin", true).await;
    let admin = session(&db, boss).await;
    let reader = session(&db, user(&db, "lecteur", "user", true).await).await;
    let uri = format!("/api/v1/vehicles/{car}/wheels");
    let stored = |id: i64| {
        let pool = db.pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT wheel_render FROM vehicles WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let image_url = |cookie: String| {
        let state = state.clone();
        async move {
            let (_, summary) = call(
                &state,
                &format!("/api/v1/vehicles/{car}/summary"),
                &[("cookie", &cookie)],
            )
            .await;
            summary["image_url"].as_str().unwrap().to_owned()
        }
    };
    let before = image_url(admin.clone()).await;

    let reply = write(&state, Method::PUT, &uri, &admin, json!({"wheel": "WY20P"})).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let saved: Value = serde_json::from_str(&reply.body).unwrap();
    assert_eq!(saved["selected"], "WY20P");
    assert_eq!(saved["auto_wheel"], "WY19B");
    assert_eq!(stored(car).await.as_deref(), Some("WY20P"));
    assert_eq!(stored(other).await, None, "the choice is per vehicle");
    let during = image_url(admin.clone()).await;
    assert_ne!(during, before, "the render version must follow the wheel");
    let (_, wheels) = call(&state, &uri, &[("cookie", &admin)]).await;
    assert_eq!(wheels["selected"], "WY20P");
    let declared: Option<String> =
        sqlx::query_scalar("SELECT wheel_type FROM vehicles WHERE id = $1")
            .bind(car)
            .fetch_one(&db.pool)
            .await
            .unwrap();
    assert_eq!(declared.as_deref(), Some("Apollo19MetallicShadow"));
    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_log WHERE action = 'vehicle.wheel' AND actor_user_id = $1",
    )
    .bind(boss)
    .fetch_one(&db.pool)
    .await
    .unwrap();
    assert_eq!(audited, 1);

    for bad in [
        json!({"wheel": "W38B"}),
        json!({"wheel": "WY0S"}),
        json!({"wheel": "wy19b"}),
        json!({"wheel": ""}),
        json!({"wheel": "WY19B,WY20P"}),
        json!({"wheel": 7}),
        json!({}),
    ] {
        let reply = write(&state, Method::PUT, &uri, &admin, bad.clone()).await;
        assert!(
            reply.status == StatusCode::BAD_REQUEST
                || reply.status == StatusCode::UNPROCESSABLE_ENTITY,
            "{bad}: {} {}",
            reply.status,
            reply.body
        );
        assert_eq!(stored(car).await.as_deref(), Some("WY20P"), "{bad}");
    }
    let reply = write(&state, Method::PUT, &uri, &admin, json!({"wheel": "W38B"})).await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);

    let reply = write(
        &state,
        Method::PUT,
        &uri,
        &reader,
        json!({"wheel": "WY18B"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    let reply = send(
        &state,
        Method::PUT,
        &uri,
        &[
            ("cookie", &format!("{admin}; tl_csrf={CSRF}")),
            ("origin", ORIGIN),
            ("content-type", "application/json"),
        ],
        Some(json!({"wheel": "WY18B"}).to_string()),
    )
    .await;
    assert_eq!(
        reply.status,
        StatusCode::FORBIDDEN,
        "a write without the CSRF echo"
    );
    assert_eq!(stored(car).await.as_deref(), Some("WY20P"));
    let reply = write(
        &state,
        Method::PUT,
        "/api/v1/vehicles/999999/wheels",
        &admin,
        json!({"wheel": "WY18B"}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);

    let reply = write(&state, Method::PUT, &uri, &admin, json!({"wheel": null})).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(stored(car).await, None);
    assert_eq!(image_url(admin).await, before);
}

#[tokio::test]
async fn the_console_settings_page_offers_the_wheel_form_and_saves_it() {
    let Some(db) = TestDb::migrated("parity_wheels_console").await else {
        return;
    };
    let state = test_state(db.pool.clone()).await;
    let car = car_with_wheels(
        &db,
        "TESTVIN0000000521",
        "modely",
        Some("Apollo19MetallicShadow"),
    )
    .await;
    let truck = car_with_wheels(&db, "TESTVIN0000000522", "cybertruck", None).await;
    let admin = session(&db, user(&db, "patron", "admin", true).await).await;
    let reader_id = user(&db, "lecteur", "user", true).await;
    let reader = session(&db, reader_id).await;
    sqlx::query("INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, 'viewer')")
        .bind(reader_id)
        .bind(car)
        .execute(&db.pool)
        .await
        .unwrap();
    let page = |cookie: String, uri: &'static str| {
        let state = state.clone();
        async move {
            send(&state, Method::GET, uri, &[("cookie", &cookie)], None)
                .await
                .body
        }
    };

    let html = page(admin.clone(), "/settings").await;
    assert!(html.contains("<legend>Jantes affichées</legend>"), "{html}");
    assert!(html.contains(&format!(r#"action="/v/{car}/wheels""#)));
    assert_eq!(
        html.matches(r#"name="wheel""#).count(),
        6,
        "Automatique and the five Model Y wheels the render service can draw"
    );
    assert!(
        html.contains("Gemini 19 pouces"),
        "the automatic label names the declared wheel"
    );
    assert!(html.contains("Induction 20 pouces, noires"));
    assert!(html.contains(&format!(r#"src="/v/{car}/car.png?wheel=WY20P""#)));
    assert!(html.contains(r#"alt="""#), "thumbnails are decorative");
    assert!(
        html.contains(
            r#"alt="Aperçu : Roues, Automatique (d'après la voiture : Gemini 19 pouces)""#
        )
    );
    assert!(html.contains(r#"role="status""#));
    assert!(!html.contains("TESTVIN"), "no VIN in the page");
    assert!(
        !html.contains(&format!("/v/{truck}/wheels")),
        "no form for a car without a render"
    );
    assert!(!html.contains(" disabled"));
    assert!(
        page(reader.clone(), "/settings")
            .await
            .contains(" disabled")
    );
    assert!(
        page(admin.clone(), "/settings?wheels=saved")
            .await
            .contains("Jantes enregistrées")
    );
    assert!(!html.contains("Jantes enregistrées"));

    let post = |cookie: String, csrf: &'static str, body: String| {
        let state = state.clone();
        async move {
            send(
                &state,
                Method::POST,
                &format!("/v/{car}/wheels"),
                &[
                    ("cookie", &format!("{cookie}; tl_csrf={CSRF}")),
                    ("origin", ORIGIN),
                    ("content-type", "application/x-www-form-urlencoded"),
                ],
                Some(format!("csrf={csrf}&{body}")),
            )
            .await
        }
    };
    let stored = || async {
        sqlx::query_scalar::<_, Option<String>>("SELECT wheel_render FROM vehicles WHERE id = $1")
            .bind(car)
            .fetch_one(&db.pool)
            .await
            .unwrap()
    };
    let saved = post(admin.clone(), CSRF, "wheel=WY20P".to_owned()).await;
    assert!(saved.status.is_redirection(), "{}", saved.body);
    assert_eq!(saved.location.as_deref(), Some("/settings?wheels=saved"));
    assert_eq!(stored().await.as_deref(), Some("WY20P"));
    let after = page(admin.clone(), "/settings").await;
    assert!(after.contains("checked"), "the saved wheel is ticked");
    assert!(after.contains(r#"alt="Aperçu : Roues, Induction 20 pouces, noires""#));
    for refused in [
        post(admin.clone(), CSRF, "wheel=W38B".to_owned()).await,
        post(admin.clone(), CSRF, "wheel=WY0S".to_owned()).await,
    ] {
        assert_eq!(refused.status, StatusCode::BAD_REQUEST);
    }
    assert_eq!(
        post(reader.clone(), CSRF, "wheel=WY18B".to_owned())
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post(admin.clone(), "forged", "wheel=WY18B".to_owned())
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(stored().await.as_deref(), Some("WY20P"));
    let cleared = post(admin.clone(), CSRF, "wheel=".to_owned()).await;
    assert!(cleared.status.is_redirection(), "{}", cleared.body);
    assert_eq!(stored().await, None);

    let script = send(&state, Method::GET, "/static/wheels.js", &[], None).await;
    assert_eq!(script.status, StatusCode::OK);
    assert!(script.body.contains("Jantes enregistrées"));
    assert!(
        script.body.contains("preview.alt"),
        "the live preview updates its alternative text"
    );
    let css = send(&state, Method::GET, "/static/ui.css", &[], None).await;
    assert_eq!(css.status, StatusCode::OK);
    assert!(
        css.body.contains(".wheel-option:has(input:checked)")
            && css.body.contains("border: 2px solid"),
        "the checked option uses a 2px border"
    );
}

/// Tesla's compositor as the dark Gemini needs it: Gemini 19" and no wheels.
async fn mock_pair(with: Vec<u8>, without: Vec<u8>) -> wiremock::MockServer {
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    for (wheel, bytes) in [("WY19B", with), ("WY0S", without)] {
        Mock::given(method("GET"))
            .and(path("/v1/compositor/"))
            .and(query_param("options", format!("$MTY46,$PPSW,${wheel}")))
            .respond_with(ResponseTemplate::new(200).set_body_raw(bytes, "image/png"))
            .mount(&server)
            .await;
    }
    server
}

const DARK: &str = "local-gemini19-black";

#[tokio::test]
async fn the_dark_gemini_is_offered_saved_and_drawn_when_the_render_service_can_draw_it() {
    let Some(db) = TestDb::migrated("parity_wheels_dark").await else {
        return;
    };
    let (with, without) = crate::http::dark_wheels::sample::renders();
    let server = mock_pair(with, without).await;
    let renders = crate::http::CarRenders::new(true, server.uri(), None);
    let state = crate::app::test_state_renders(db.pool.clone(), renders).await;
    let car = car_with_wheels(
        &db,
        "TESTVIN0000000531",
        "modely",
        Some("Apollo19MetallicShadow"),
    )
    .await;
    let truck = car_with_wheels(&db, "TESTVIN0000000532", "modelx", None).await;
    let admin = session(&db, user(&db, "patron", "admin", true).await).await;
    let uri = format!("/api/v1/vehicles/{car}/wheels");

    let (_, wheels) = call(&state, &uri, &[("cookie", &admin)]).await;
    assert_eq!(
        codes(&wheels["options"]),
        ["WY18B", "WY19B", DARK, "WY19P", "WY20P", "WY21P"]
    );
    assert_eq!(wheels["options"][2]["label"], "Gemini 19 pouces, noires");
    let (_, other_body) = call(
        &state,
        &format!("/api/v1/vehicles/{truck}/wheels"),
        &[("cookie", &admin)],
    )
    .await;
    assert!(!codes(&other_body["options"]).contains(&DARK));

    let reply = write(&state, Method::PUT, &uri, &admin, json!({"wheel": DARK})).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let saved: Value = serde_json::from_str(&reply.body).unwrap();
    assert_eq!(saved["selected"], DARK);
    assert_eq!(saved["auto_wheel"], "WY19B");
    let stored: Option<String> =
        sqlx::query_scalar("SELECT wheel_render FROM vehicles WHERE id = $1")
            .bind(car)
            .fetch_one(&db.pool)
            .await
            .unwrap();
    assert_eq!(stored.as_deref(), Some(DARK));
    let image = send(
        &state,
        Method::GET,
        &format!("/v/{car}/car.png?wheel={DARK}"),
        &[("cookie", &admin)],
        None,
    )
    .await;
    assert_eq!(image.status, StatusCode::OK);
    let foreign = write(
        &state,
        Method::PUT,
        &format!("/api/v1/vehicles/{truck}/wheels"),
        &admin,
        json!({"wheel": DARK}),
    )
    .await;
    assert_eq!(
        foreign.status,
        StatusCode::BAD_REQUEST,
        "only the Model Y has it"
    );
    let requests = server.received_requests().await.unwrap();
    assert!(
        requests
            .iter()
            .all(|request| !request.url.query().unwrap_or_default().contains("local"))
    );
}

#[tokio::test]
async fn the_dark_gemini_is_not_offered_nor_savable_when_it_cannot_be_drawn() {
    let Some(db) = TestDb::migrated("parity_wheels_dark_off").await else {
        return;
    };
    let (with, _) = crate::http::dark_wheels::sample::renders();
    let server = mock_pair(with.clone(), with).await;
    let renders = crate::http::CarRenders::new(true, server.uri(), None);
    let state = crate::app::test_state_renders(db.pool.clone(), renders).await;
    let car = car_with_wheels(
        &db,
        "TESTVIN0000000533",
        "modely",
        Some("Apollo19MetallicShadow"),
    )
    .await;
    sqlx::query("UPDATE vehicles SET wheel_render = $2 WHERE id = $1")
        .bind(car)
        .bind(DARK)
        .execute(&db.pool)
        .await
        .unwrap();
    let admin = session(&db, user(&db, "patron", "admin", true).await).await;
    let uri = format!("/api/v1/vehicles/{car}/wheels");

    let (_, wheels) = call(&state, &uri, &[("cookie", &admin)]).await;
    assert_eq!(
        codes(&wheels["options"]),
        ["WY18B", "WY19B", "WY19P", "WY20P", "WY21P"]
    );
    assert_eq!(
        wheels["selected"],
        Value::Null,
        "a stored choice that cannot be drawn is not shown as chosen"
    );
    let reply = write(&state, Method::PUT, &uri, &admin, json!({"wheel": DARK})).await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{}", reply.body);
    let image = send(
        &state,
        Method::GET,
        &format!("/v/{car}/car.png"),
        &[("cookie", &admin)],
        None,
    )
    .await;
    assert_eq!(
        image.status,
        StatusCode::OK,
        "the plain Gemini is served instead of an error"
    );
}
