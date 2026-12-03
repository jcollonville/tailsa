// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Drive and charge lists and detail pages. Pagination is keyset on the sort column.
//! Coordinates are drawn, not written to logs or to the page.

use std::fmt::Write as _;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Redirect, Response};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::format::{self};
use super::ui::{remember_vehicle, signed_page};

use crate::app::AppState;

const PAGE: usize = 50;
#[derive(Clone, Copy, PartialEq, Eq)]
enum Sort {
    Start,
    Distance,
    Duration,
}

#[derive(Deserialize, Default, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct ListQuery {
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    min_km: Option<f64>,
    #[serde(default)]
    min_s: Option<i32>,
    #[serde(default)]
    suspect: Option<String>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    before: Option<String>,
    #[serde(default)]
    before_id: Option<i64>,
}

#[derive(Clone, sqlx::FromRow, Serialize, utoipa::ToSchema)]
#[schema(as = DriveListRow)]
pub(crate) struct DriveRow {
    id: i64,
    start_at: DateTime<Utc>,
    end_at: Option<DateTime<Utc>>,
    distance_km: Option<f64>,
    duration_s: Option<i32>,
    energy_used_kwh: Option<f64>,
    energy_kwh: Option<f64>,
    start_battery_level: Option<f64>,
    end_battery_level: Option<f64>,
    /// Mean outside temperature over the drive points, in °C; `null` when not measured.
    outside_temp_avg_c: Option<f64>,
    source: String,
    start_address: Option<String>,
    end_address: Option<String>,
    start_geofence: Option<String>,
    end_geofence: Option<String>,
}

#[derive(Clone, sqlx::FromRow, Serialize, utoipa::ToSchema)]
#[schema(as = ChargeListRow)]
pub(crate) struct ChargeRow {
    id: i64,
    start_at: DateTime<Utc>,
    end_at: Option<DateTime<Utc>>,
    energy_added_kwh: Option<f64>,
    duration_s: Option<i32>,
    cost: Option<f64>,
    is_dc: Option<bool>,
    charger_type: Option<String>,
    max_power_kw: Option<f64>,
    start_battery_level: Option<f64>,
    end_battery_level: Option<f64>,
    source: String,
    address: Option<String>,
    geofence: Option<String>,
}

struct Bounds<'a> {
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    source: Option<&'a str>,
    min_km: Option<f64>,
    min_s: Option<i32>,
    suspect: Option<&'a str>,
    before: Option<DateTime<Utc>>,
    before_num: Option<f64>,
    before_id: Option<i64>,
    sort: Sort,
}

fn gap_distance_label(metres: Option<f64>) -> String {
    let Some(metres) = metres.filter(|metres| metres.is_finite() && *metres >= 0.0) else {
        return "—".to_owned();
    };
    if metres < 50.0 {
        return format!("< 50{}m", format::NNBSP);
    }
    if metres < 1_000.0 {
        let rounded = (metres / 10.0).round() * 10.0;
        return format!("{}{}m", format::number(rounded, 0), format::NNBSP);
    }
    format::km(Some(metres / 1_000.0))
}

fn odometer_delta_label(delta_km: Option<f64>) -> String {
    let Some(delta) = delta_km.filter(|delta| delta.is_finite()) else {
        return "—".to_owned();
    };
    let sign = if delta > 0.0 { "+" } else { "" };
    format!("{sign}{}", format::unit(Some(delta), 2, "km"))
}

pub(super) async fn drives_csv(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Query(query): Query<ListQuery>,
) -> Response {
    let Some(opened) = open_vehicle(&app, &headers, id).await else {
        return Redirect::to("/").into_response();
    };
    let page = match opened {
        Ok(page) => page,
        Err(response) => return response,
    };
    let _ = page;
    let mut bounds = bounds_from(&query);
    bounds.before = None;
    bounds.before_id = None;
    let rows = drive_page(&app, id, &bounds, 5_000)
        .await
        .unwrap_or_default();
    let mut csv =
        String::from("id,start_at,end_at,distance_km,duration_s,energy_used_kwh,source\n");
    for row in rows.into_iter().take(5_000) {
        let _ = writeln!(
            csv,
            "{},{},{},{},{},{},{}",
            row.id,
            row.start_at.to_rfc3339(),
            row.end_at.map(|at| at.to_rfc3339()).unwrap_or_default(),
            fmt_num(row.distance_km),
            row.duration_s
                .map(|value| value.to_string())
                .unwrap_or_default(),
            fmt_num(row.energy_used_kwh),
            row.source
        );
    }
    csv_response(csv)
}

pub(super) async fn charges_csv(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Query(query): Query<ListQuery>,
) -> Response {
    let Some(opened) = open_vehicle(&app, &headers, id).await else {
        return Redirect::to("/").into_response();
    };
    if let Err(response) = opened {
        return response;
    }
    let mut bounds = bounds_from(&query);
    bounds.before = None;
    bounds.before_id = None;
    let rows = charge_page(&app, id, &bounds, 5_000)
        .await
        .unwrap_or_default();
    let mut csv =
        String::from("id,start_at,end_at,energy_added_kwh,duration_s,cost,is_dc,source\n");
    for row in rows.into_iter().take(5_000) {
        let _ = writeln!(
            csv,
            "{},{},{},{},{},{},{},{}",
            row.id,
            row.start_at.to_rfc3339(),
            row.end_at.map(|at| at.to_rfc3339()).unwrap_or_default(),
            fmt_num(row.energy_added_kwh),
            row.duration_s
                .map(|value| value.to_string())
                .unwrap_or_default(),
            fmt_num(row.cost),
            row.is_dc.map(|value| value.to_string()).unwrap_or_default(),
            row.source
        );
    }
    csv_response(csv)
}

async fn open_vehicle(
    app: &AppState,
    headers: &HeaderMap,
    id: i64,
) -> Option<Result<super::ui::Page, Response>> {
    let page = signed_page(app, headers).await?;
    if !page.vehicles.iter().any(|vehicle| vehicle.id == id) {
        return Some(Err(
            (axum::http::StatusCode::NOT_FOUND, "not found").into_response()
        ));
    }
    remember_vehicle(app, &page.session_id, id).await;
    Some(Ok(page))
}

fn bounds_from(query: &ListQuery) -> Bounds<'_> {
    let sort = match query.sort.as_deref() {
        Some("distance") => Sort::Distance,
        Some("duration") => Sort::Duration,
        _ => Sort::Start,
    };
    let before = query.before.as_deref().and_then(|value| value.parse().ok());
    let before_num = query.before.as_deref().and_then(|value| value.parse().ok());
    Bounds {
        from: query.from.as_deref().and_then(parse_time),
        to: query.to.as_deref().and_then(parse_time),
        source: allowed_source(query.source.as_deref()),
        min_km: query.min_km,
        min_s: query.min_s,
        suspect: allowed_suspect(query.suspect.as_deref()),
        before: if matches!(sort, Sort::Start) {
            before
        } else {
            None
        },
        before_num: if matches!(sort, Sort::Start) {
            None
        } else {
            before_num
        },
        before_id: query.before_id,
        sort,
    }
}

fn allowed_source(value: Option<&str>) -> Option<&str> {
    matches!(value, Some("poll" | "stream" | "teslamate" | "manual")).then_some(value)?
}

fn allowed_suspect(value: Option<&str>) -> Option<&str> {
    matches!(value, Some("zero_km" | "no_energy" | "open")).then_some(value)?
}

fn parse_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&Utc))
        .or_else(|| {
            chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
                .ok()
                .and_then(|date| date.and_hms_opt(0, 0, 0))
                .map(|time| time.and_utc())
        })
}

const DRIVE_FILTER: &str = "d.vehicle_id = $1
           AND d.deleted_at IS NULL
           AND ($2::timestamptz IS NULL OR d.start_at >= $2)
           AND ($3::timestamptz IS NULL OR d.start_at < $3)
           AND ($4::text IS NULL OR d.source = $4)
           AND ($5::float8 IS NULL OR COALESCE(d.distance_km, 0) >= $5)
           AND ($6::int IS NULL OR COALESCE(d.duration_s, 0) >= $6)
           AND ($7::text IS NULL OR (
                ($7 = 'zero_km' AND COALESCE(d.distance_km, 0) = 0)
             OR ($7 = 'no_energy' AND COALESCE(d.energy_used_kwh, 0) = 0)
             OR ($7 = 'open' AND d.end_at IS NULL AND d.start_at < now() - interval '24 hours')))";

const CHARGE_FILTER: &str = "c.vehicle_id = $1
           AND c.deleted_at IS NULL
           AND ($2::timestamptz IS NULL OR c.start_at >= $2)
           AND ($3::timestamptz IS NULL OR c.start_at < $3)
           AND ($4::text IS NULL OR c.source = $4)
           AND ($5::float8 IS NULL OR COALESCE(c.energy_added_kwh, 0) >= $5)
           AND ($6::int IS NULL OR COALESCE(c.duration_s, 0) >= $6)
           AND ($7::text IS NULL OR (
                ($7 = 'zero_km' AND COALESCE(c.energy_added_kwh, 0) = 0)
             OR ($7 = 'no_energy' AND COALESCE(c.energy_used_kwh, 0) = 0)
             OR ($7 = 'open' AND c.end_at IS NULL AND c.start_at < now() - interval '24 hours')))";

async fn drive_page(
    app: &AppState,
    vehicle_id: i64,
    bounds: &Bounds<'_>,
    limit: i64,
) -> Result<Vec<DriveRow>, sqlx::Error> {
    let sql = match bounds.sort {
        Sort::Start => drive_sql(
            "($8::timestamptz IS NULL OR (d.start_at, d.id) < ($8, $9))",
            "d.start_at DESC, d.id DESC",
        ),
        Sort::Distance => drive_sql(
            "($8::float8 IS NULL OR (COALESCE(d.distance_km, -1e308), d.id) < ($8, $9))",
            "d.distance_km DESC NULLS LAST, d.id DESC",
        ),
        Sort::Duration => drive_sql(
            "($8::float8 IS NULL OR (COALESCE(d.duration_s::float8, -1), d.id) < ($8, $9))",
            "d.duration_s DESC NULLS LAST, d.id DESC",
        ),
    };
    let cursor_time = bounds.before;
    let cursor_num = bounds.before_num;
    let query = sqlx::query_as::<_, DriveRow>(&sql)
        .bind(vehicle_id)
        .bind(bounds.from)
        .bind(bounds.to)
        .bind(bounds.source)
        .bind(bounds.min_km)
        .bind(bounds.min_s)
        .bind(bounds.suspect);
    match bounds.sort {
        Sort::Start => {
            query
                .bind(cursor_time)
                .bind(bounds.before_id)
                .bind(limit)
                .fetch_all(&app.inner.db)
                .await
        }
        Sort::Distance | Sort::Duration => {
            query
                .bind(cursor_num)
                .bind(bounds.before_id)
                .bind(limit)
                .fetch_all(&app.inner.db)
                .await
        }
    }
}

fn drive_sql(cursor: &str, order: &str) -> String {
    let energy = super::stats::drive_energy_sql("d", "v");
    format!(
        "SELECT d.id, d.start_at, d.end_at, d.distance_km, d.duration_s, d.energy_used_kwh, d.source,
                {energy} AS energy_kwh, d.start_battery_level, d.end_battery_level,
                d.outside_temp_avg_c,
                start_addr.display_name AS start_address,
                end_addr.display_name AS end_address,
                start_fence.name AS start_geofence,
                end_fence.name AS end_geofence
         FROM drives d
         JOIN vehicles v ON v.id = d.vehicle_id
         LEFT JOIN addresses start_addr ON start_addr.id = d.start_address_id
         LEFT JOIN addresses end_addr ON end_addr.id = d.end_address_id
         LEFT JOIN geofences start_fence ON start_fence.id = d.start_geofence_id
         LEFT JOIN geofences end_fence ON end_fence.id = d.end_geofence_id
         WHERE {DRIVE_FILTER}
           AND {cursor}
         ORDER BY {order}
         LIMIT $10"
    )
}

async fn charge_page(
    app: &AppState,
    vehicle_id: i64,
    bounds: &Bounds<'_>,
    limit: i64,
) -> Result<Vec<ChargeRow>, sqlx::Error> {
    let sql = match bounds.sort {
        Sort::Start => charge_sql(
            "($8::timestamptz IS NULL OR (c.start_at, c.id) < ($8, $9))",
            "c.start_at DESC, c.id DESC",
        ),
        Sort::Distance => charge_sql(
            "($8::float8 IS NULL OR (COALESCE(c.energy_added_kwh, -1e308), c.id) < ($8, $9))",
            "c.energy_added_kwh DESC NULLS LAST, c.id DESC",
        ),
        Sort::Duration => charge_sql(
            "($8::float8 IS NULL OR (COALESCE(c.duration_s::float8, -1), c.id) < ($8, $9))",
            "c.duration_s DESC NULLS LAST, c.id DESC",
        ),
    };
    let query = sqlx::query_as::<_, ChargeRow>(&sql)
        .bind(vehicle_id)
        .bind(bounds.from)
        .bind(bounds.to)
        .bind(bounds.source)
        .bind(bounds.min_km)
        .bind(bounds.min_s)
        .bind(bounds.suspect);
    match bounds.sort {
        Sort::Start => {
            query
                .bind(bounds.before)
                .bind(bounds.before_id)
                .bind(limit)
                .fetch_all(&app.inner.db)
                .await
        }
        Sort::Distance | Sort::Duration => {
            query
                .bind(bounds.before_num)
                .bind(bounds.before_id)
                .bind(limit)
                .fetch_all(&app.inner.db)
                .await
        }
    }
}

fn charge_sql(cursor: &str, order: &str) -> String {
    format!(
        "SELECT c.id, c.start_at, c.end_at, c.energy_added_kwh, c.energy_used_kwh, c.duration_s,
                c.cost, c.is_dc, c.charger_type, c.max_power_kw,
                c.start_battery_level, c.end_battery_level, c.source,
                addr.display_name AS address,
                fence.name AS geofence
         FROM charges c
         LEFT JOIN addresses addr ON addr.id = c.address_id
         LEFT JOIN geofences fence ON fence.id = c.geofence_id
         WHERE {CHARGE_FILTER}
           AND {cursor}
         ORDER BY {order}
         LIMIT $10"
    )
}

type DriveTotals = (i64, Option<f64>, Option<i64>, Option<f64>);
type ChargeTotals = (i64, Option<f64>, Option<i64>, Option<f64>, Option<f64>);

/// Aggregates over the whole filtered range, ignoring the page cursor.
async fn drive_totals(
    app: &AppState,
    vehicle_id: i64,
    bounds: &Bounds<'_>,
) -> Vec<(&'static str, String)> {
    let energy = super::stats::drive_energy_sql("d", "v");
    let row: Option<DriveTotals> = sqlx::query_as(&format!(
        "SELECT COUNT(*), SUM(d.distance_km), SUM(d.duration_s)::bigint, SUM({energy})
         FROM drives d JOIN vehicles v ON v.id = d.vehicle_id
         WHERE {DRIVE_FILTER}"
    ))
    .bind(vehicle_id)
    .bind(bounds.from)
    .bind(bounds.to)
    .bind(bounds.source)
    .bind(bounds.min_km)
    .bind(bounds.min_s)
    .bind(bounds.suspect)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten();
    let Some((count, distance, seconds, energy)) = row else {
        return Vec::new();
    };
    vec![
        ("Trajets", format::count(count)),
        ("Distance", format::km(Some(distance.unwrap_or(0.0)))),
        ("Au volant", format::duration(Some(seconds.unwrap_or(0)))),
        ("Énergie", format::kwh(energy)),
        (
            "Efficacité",
            format::unit(format::efficiency(energy, distance), 0, "Wh/km"),
        ),
    ]
}

async fn charge_totals(
    app: &AppState,
    vehicle_id: i64,
    bounds: &Bounds<'_>,
) -> Vec<(&'static str, String)> {
    let row: Option<ChargeTotals> = sqlx::query_as(&format!(
        "SELECT COUNT(*), SUM(c.energy_added_kwh), SUM(c.duration_s)::bigint, SUM(c.cost),
                    SUM(c.energy_added_kwh) FILTER (WHERE c.is_dc)
             FROM charges c
             WHERE {CHARGE_FILTER}"
    ))
    .bind(vehicle_id)
    .bind(bounds.from)
    .bind(bounds.to)
    .bind(bounds.source)
    .bind(bounds.min_km)
    .bind(bounds.min_s)
    .bind(bounds.suspect)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten();
    let Some((count, energy, seconds, cost, dc)) = row else {
        return Vec::new();
    };
    let share = match (energy, dc) {
        (Some(total), Some(dc)) if total > 0.0 => Some(dc / total * 100.0),
        (Some(total), None) if total > 0.0 => Some(0.0),
        _ => None,
    };
    vec![
        ("Charges", format::count(count)),
        ("Énergie ajoutée", format::kwh(Some(energy.unwrap_or(0.0)))),
        ("Branchée", format::duration(Some(seconds.unwrap_or(0)))),
        ("Coût", format::money(cost)),
        ("Part DC", format::percent(share)),
    ]
}

fn fmt_num(value: Option<f64>) -> String {
    value.map_or_else(String::new, |value| format!("{value:.3}"))
}

fn csv_response(body: String) -> Response {
    let mut response = (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/csv; charset=utf-8"),
        )],
        body,
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;
    use tower::ServiceExt;

    #[tokio::test]
    async fn drive_list_is_keyset_and_csv_omits_coordinates() {
        let Some(db) = crate::test_util::TestDb::migrated("trips").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let vehicle: (i64,) = sqlx::query_as(
            "INSERT INTO vehicles (vin, name) VALUES ('5YJ30000000000099', 'Liste') RETURNING id",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        for (hour, km) in [(10, 0.0), (11, 12.0)] {
            sqlx::query(
                "INSERT INTO drives (vehicle_id, start_at, end_at, distance_km, duration_s, energy_used_kwh, source)
                 VALUES ($1, $2, $3, $4, 600, 1.5, 'poll')",
            )
            .bind(vehicle.0)
            .bind(chrono::Utc.with_ymd_and_hms(2024, 6, 1, hour, 0, 0).unwrap())
            .bind(chrono::Utc.with_ymd_and_hms(2024, 6, 1, hour, 10, 0).unwrap())
            .bind(km)
            .execute(&db.pool)
            .await
            .unwrap();
        }
        let login = crate::identity::login(&state, "admin", "test-password", "", "127.0.0.1")
            .await
            .unwrap();
        let crate::identity::LoginResult::Session(issued) = login else {
            panic!("session");
        };
        sqlx::query("UPDATE users SET must_change_password = false, totp_enabled = true")
            .execute(&db.pool)
            .await
            .unwrap();
        let cookie = format!("__Host-tl_session={}", issued.id);
        let later: (i64,) =
            sqlx::query_as("SELECT id FROM drives WHERE vehicle_id = $1 AND distance_km = 12")
                .bind(vehicle.0)
                .fetch_one(&db.pool)
                .await
                .unwrap();
        let cursor = super::ListQuery {
            sort: Some("start".to_owned()),
            before: Some("2024-06-01T11:00:00+00:00".to_owned()),
            before_id: Some(later.0),
            ..super::ListQuery::default()
        };
        let older = super::drive_page(&state, vehicle.0, &super::bounds_from(&cursor), 50)
            .await
            .unwrap();
        assert_eq!(older.len(), 1);
        assert_eq!(older[0].distance_km, Some(0.0));
        let csv = get(&state, &format!("/v/{}/drives.csv", vehicle.0), &cookie).await;
        assert!(csv.starts_with("id,start_at"));
        assert!(!csv.to_ascii_lowercase().contains("latitude"));
    }

    async fn get(state: &crate::app::AppState, uri: &str, cookie: &str) -> String {
        let response = super::super::router(state.clone())
            .oneshot(
                axum::http::Request::builder()
                    .uri(uri)
                    .header(axum::http::header::COOKIE, cookie)
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let bytes = http_body_util::BodyExt::collect(response.into_body())
            .await
            .unwrap()
            .to_bytes();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

/// Keyset cursor for the next page of a filtered list.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ListCursorJson {
    pub before: String,
    pub before_id: i64,
}

/// One page of the console list (same filters, sort and cursor as `/v/{id}/drives`).
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct DriveListJson {
    pub items: Vec<DriveRow>,
    /// Totals over the whole filtered range, formatted in French.
    pub totals: Vec<super::contract::FactJson>,
    pub next: Option<ListCursorJson>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ChargeListJson {
    pub items: Vec<ChargeRow>,
    pub totals: Vec<super::contract::FactJson>,
    pub next: Option<ListCursorJson>,
}

/// A pair of drives that look split by a short moving gap.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct SplitCandidateJson {
    pub earlier_id: i64,
    pub later_id: i64,
    pub earlier_start: DateTime<Utc>,
    pub earlier_end: DateTime<Utc>,
    pub later_start: DateTime<Utc>,
    pub later_end: DateTime<Utc>,
    pub gap_secs: i64,
    /// Distance between the two endpoints, formatted ("120 m").
    pub gap: String,
    /// Odometer difference, formatted.
    pub odometer_delta: String,
}

fn facts(totals: Vec<(&'static str, String)>) -> Vec<super::contract::FactJson> {
    totals
        .into_iter()
        .map(|(label, value)| super::contract::FactJson {
            label: label.to_owned(),
            value,
        })
        .collect()
}

fn api_vehicle(id: i64) -> Result<(), super::ApiError> {
    if super::vehicle_visible(id) {
        Ok(())
    } else {
        Err(super::ApiError::NotFound)
    }
}

#[utoipa::path(get, path = "/api/v1/vehicles/{id}/drives", tag = "read",
    params(("id" = i64, Path), ListQuery),
    responses((status = 200, body = DriveListJson), (status = 404, body = super::ErrorBody)))]
pub(crate) async fn api_drives(
    State(app): State<AppState>,
    Path(id): Path<i64>,
    Query(query): Query<ListQuery>,
) -> Result<axum::Json<DriveListJson>, super::ApiError> {
    api_vehicle(id)?;
    let bounds = bounds_from(&query);
    let mut rows = drive_page(&app, id, &bounds, i64::try_from(PAGE).unwrap_or(50) + 1)
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "drive list failed");
            super::ApiError::Internal
        })?;
    let next = (rows.len() > PAGE).then(|| {
        let last = &rows[PAGE - 1];
        let before = match bounds.sort {
            Sort::Start => last.start_at.to_rfc3339(),
            Sort::Distance => fmt_num(last.distance_km),
            Sort::Duration => last.duration_s.unwrap_or(0).to_string(),
        };
        ListCursorJson {
            before,
            before_id: last.id,
        }
    });
    rows.truncate(PAGE);
    let totals = facts(drive_totals(&app, id, &bounds).await);
    Ok(axum::Json(DriveListJson {
        items: rows,
        totals,
        next,
    }))
}

#[utoipa::path(get, path = "/api/v1/vehicles/{id}/charges", tag = "read",
    params(("id" = i64, Path), ListQuery),
    responses((status = 200, body = ChargeListJson), (status = 404, body = super::ErrorBody)))]
pub(crate) async fn api_charges(
    State(app): State<AppState>,
    Path(id): Path<i64>,
    Query(query): Query<ListQuery>,
) -> Result<axum::Json<ChargeListJson>, super::ApiError> {
    api_vehicle(id)?;
    let bounds = bounds_from(&query);
    let mut rows = charge_page(&app, id, &bounds, i64::try_from(PAGE).unwrap_or(50) + 1)
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "charge list failed");
            super::ApiError::Internal
        })?;
    let next = (rows.len() > PAGE).then(|| {
        let last = &rows[PAGE - 1];
        let before = match bounds.sort {
            Sort::Start => last.start_at.to_rfc3339(),
            Sort::Distance => fmt_num(last.energy_added_kwh),
            Sort::Duration => last.duration_s.unwrap_or(0).to_string(),
        };
        ListCursorJson {
            before,
            before_id: last.id,
        }
    });
    rows.truncate(PAGE);
    let totals = facts(charge_totals(&app, id, &bounds).await);
    Ok(axum::Json(ChargeListJson {
        items: rows,
        totals,
        next,
    }))
}

#[utoipa::path(get, path = "/api/v1/vehicles/{id}/drives/split-candidates", tag = "read",
    params(("id" = i64, Path)),
    responses((status = 200, body = Vec<SplitCandidateJson>), (status = 404, body = super::ErrorBody)))]
pub(crate) async fn api_split_candidates(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<axum::Json<Vec<SplitCandidateJson>>, super::ApiError> {
    api_vehicle(id)?;
    let grace_secs = i64::try_from(app.inner.config.drive_end_grace.as_secs()).unwrap_or(300);
    let rows = crate::persist::split_candidates(&app.inner.db, id, grace_secs)
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "split candidate list failed");
            super::ApiError::Internal
        })?;
    Ok(axum::Json(
        rows.into_iter()
            .map(|row| SplitCandidateJson {
                earlier_id: row.earlier_id,
                later_id: row.later_id,
                earlier_start: row.earlier_start,
                earlier_end: row.earlier_end,
                later_start: row.later_start,
                later_end: row.later_end,
                gap_secs: row.gap_secs,
                gap: gap_distance_label(row.gap_m),
                odometer_delta: odometer_delta_label(row.odometer_delta_km),
            })
            .collect(),
    ))
}
