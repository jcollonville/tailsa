// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

use axum::Json;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::response::IntoResponse;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::ApiError;
use crate::app::AppState;
use crate::elevation::{ElevationOrigin, origin_from_sources};
use crate::error::redact_secrets;
use crate::rdp::{rdp_limit, stride_indices};

#[utoipa::path(
    get,
    path = "/api/v1/vehicles",
    tag = "read",
    responses(
        (status = 200, body = Vec<VehicleJson>),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody)
    )
)]
pub(crate) async fn list_vehicles(
    State(app): State<AppState>,
) -> Result<Json<Vec<VehicleJson>>, ApiError> {
    let mut rows = sqlx::query_as::<_, VehicleJson>(
        "SELECT v.id, v.vin, v.name, v.model, v.exterior_color, v.wheel_type, v.wheel_render, s.activity,
                s.battery_level, s.rated_range_km, s.odometer_km, s.latitude, s.longitude,
                s.speed_kmh, s.charger_power_kw, s.last_poll_at, s.last_error
         FROM vehicles v
         LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
         ORDER BY v.id",
    )
    .fetch_all(&app.inner.db)
    .await
    .map_err(internal)?;
    rows.retain(|row| super::vehicle_visible(row.id));
    mark_car_renders(&app, &mut rows);
    Ok(Json(rows))
}

#[utoipa::path(
    get,
    path = "/api/v1/vehicles/{id}",
    tag = "read",
    params(("id" = i64, Path, description = "Record id")),
    responses(
        (status = 200, body = VehicleJson),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody),
        (status = 404, description = "Unknown or inaccessible vehicle or record", body = super::ErrorBody)
    )
)]
pub(crate) async fn vehicle(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<VehicleJson>, ApiError> {
    allow_vehicle(id)?;
    let mut row = sqlx::query_as::<_, VehicleJson>(
        "SELECT v.id, v.vin, v.name, v.model, v.exterior_color, v.wheel_type, v.wheel_render, s.activity,
                s.battery_level, s.rated_range_km, s.odometer_km, s.latitude, s.longitude,
                s.speed_kmh, s.charger_power_kw, s.last_poll_at, s.last_error
         FROM vehicles v
         LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
         WHERE v.id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .map_err(internal)?
    .ok_or(ApiError::NotFound)?;
    mark_car_renders(&app, std::slice::from_mut(&mut row));
    Ok(Json(row))
}

fn mark_car_renders(app: &AppState, rows: &mut [VehicleJson]) {
    let enabled = app.inner.car_renders.enabled();
    for row in rows {
        row.car_render = enabled
            && super::car::Look::from(row.model.as_deref(), row.exterior_color.as_deref())
                .with_render(row.exterior_color.as_deref(), row.wheel_type.as_deref())
                .with_wheel_choice(row.wheel_render.as_deref())
                .render
                .is_some();
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/vehicles/{id}/state",
    tag = "read",
    params(("id" = i64, Path, description = "Record id")),
    responses(
        (status = 200, body = StateJson),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody),
        (status = 404, description = "Unknown or inaccessible vehicle or record", body = super::ErrorBody)
    )
)]
pub(crate) async fn vehicle_state(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<StateJson>, ApiError> {
    allow_vehicle(id)?;
    let exists: Option<(i64,)> = sqlx::query_as("SELECT id FROM vehicles WHERE id = $1")
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .map_err(internal)?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    let sql = format!(
        "SELECT vehicle_id, activity, {columns} FROM vehicle_state WHERE vehicle_id = $1",
        columns = STATE_FIELDS.join(", ")
    );
    let mut row = sqlx::query_as::<_, StateJson>(&sql)
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .map_err(internal)?
        .unwrap_or_else(|| StateJson::offline(id));
    let fresh = charge_reading_fresh(&app, id).await;
    annotate_charge_status(&mut row, fresh);
    if let Some(vin) = vehicle_vin(&app.inner.db, id).await {
        app.inner
            .archive
            .reported_data_source(&vin)
            .await
            .clone_into(&mut row.data_source);
        row.telemetry_skip_reason = match &app.inner.archive.telemetry {
            Some(target) => target.skip_reason(&vin).await,
            None => None,
        };
        row.telemetry_health = Some(
            app.inner
                .archive
                .vehicle_health(
                    &vin,
                    row.activity == "asleep",
                    matches!(
                        row.activity.as_str(),
                        "online" | "driving" | "charging" | "updating"
                    ),
                )
                .await
                .code()
                .to_owned(),
        );
    }
    Ok(Json(row))
}

#[utoipa::path(
    get,
    path = "/api/v1/fleet/usage",
    tag = "read",
    responses(
        (status = 200, body = FleetUsageJson),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody)
    )
)]
pub(crate) async fn fleet_usage(
    State(app): State<AppState>,
) -> Result<Json<FleetUsageJson>, ApiError> {
    let gate = crate::budget::gate(&app.inner.db, budget_query(&app, Utc::now())).await;
    let mut body = FleetUsageJson::from_gate(&gate);
    if app.inner.archive.any_fresh_telemetry().await {
        "telemetry".clone_into(&mut body.data_source);
    } else {
        "polling".clone_into(&mut body.data_source);
    }
    Ok(Json(body))
}

pub(super) fn budget_query(app: &AppState, now: DateTime<Utc>) -> crate::budget::BudgetQuery {
    let snap = app.inner.runtime.snapshot();
    let daily = snap.daily_cap;
    let monthly = snap.monthly_cap.max(daily);
    crate::budget::BudgetQuery {
        daily_cap: daily,
        monthly_cap: monthly,
        now,
        dynamic: snap.dynamic_budget,
        seed_calls: snap.month_seed,
        seed_month: snap.month_seed_month,
    }
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct FleetUsageJson {
    pub day: String,
    pub today_calls: i64,
    pub month_calls: i64,
    pub today_estimated_cost_usd: f64,
    pub estimated_cost_usd: f64,
    pub daily_cap: i64,
    pub monthly_cap: i64,
    pub vehicle_data_paused: bool,
    pub pause_reason: Option<String>,
    pub billing_paused_until: Option<DateTime<Utc>>,
    pub blocked_since: Option<DateTime<Utc>>,
    pub next_probe_at: Option<DateTime<Utc>>,
    pub probe_with_list: bool,
    pub effective_daily_cap: i64,
    pub dynamic_budget: bool,
    pub month_seed: i64,
    /// `polling` or `telemetry`.
    #[serde(default)]
    pub data_source: String,
}

impl FleetUsageJson {
    fn from_gate(gate: &crate::budget::Gate) -> Self {
        let day = Utc::now().date_naive().to_string();
        Self {
            day,
            today_calls: gate.today_calls,
            month_calls: gate.month_calls,
            today_estimated_cost_usd: gate.today_cost_usd(),
            estimated_cost_usd: gate.month_cost_usd(),
            daily_cap: gate.daily_cap,
            monthly_cap: gate.monthly_cap,
            vehicle_data_paused: gate.blocks_vehicle_data(),
            pause_reason: gate.pause.map(|kind| kind.as_str().to_owned()),
            billing_paused_until: gate.block.map(|block| block.next_probe),
            blocked_since: gate.block.map(|block| block.since),
            next_probe_at: gate.block.map(|block| block.next_probe),
            probe_with_list: gate.block.is_some_and(|block| block.probe_list),
            effective_daily_cap: gate.effective_daily_cap,
            dynamic_budget: gate.dynamic,
            month_seed: gate.seed_calls,
            data_source: "polling".to_owned(),
        }
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/drives",
    tag = "read",
    params(ListQuery),
    responses(
        (status = 200, body = Page<DriveJson>),
        (status = 400, description = "Invalid query", body = super::ErrorBody),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody)
    )
)]
pub(crate) async fn list_drives(
    State(app): State<AppState>,
    Query(query): Query<ListQuery>,
) -> Result<Json<Page<DriveJson>>, ApiError> {
    if let Some(id) = query.vehicle_id {
        allow_vehicle(id)?;
    }
    let page = page_params(query.page, query.per_page)?;
    let total: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM drives
         WHERE deleted_at IS NULL
           AND ($1::bigint IS NULL OR vehicle_id = $1)
           AND ($2::timestamptz IS NULL OR start_at >= $2)
           AND ($3::timestamptz IS NULL OR start_at < $3)",
    )
    .bind(query.vehicle_id)
    .bind(query.from)
    .bind(query.to)
    .fetch_one(&app.inner.db)
    .await
    .map_err(internal)?;
    let mut data = sqlx::query_as::<_, DriveJson>(&drive_select(
        "WHERE ($1::bigint IS NULL OR d.vehicle_id = $1)
           AND ($2::timestamptz IS NULL OR d.start_at >= $2)
           AND ($3::timestamptz IS NULL OR d.start_at < $3)
         ORDER BY d.start_at DESC
         LIMIT $4 OFFSET $5",
    ))
    .bind(query.vehicle_id)
    .bind(query.from)
    .bind(query.to)
    .bind(page.limit)
    .bind(page.offset)
    .fetch_all(&app.inner.db)
    .await
    .map_err(internal)?;
    data.retain(|row| super::vehicle_visible(row.vehicle_id));
    Ok(Json(Page {
        data,
        page: page.page,
        per_page: page.per_page,
        total: total.0,
    }))
}

fn allow_vehicle(id: i64) -> Result<(), ApiError> {
    if super::vehicle_visible(id) {
        Ok(())
    } else {
        Err(ApiError::NotFound)
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/drives/{id}",
    tag = "read",
    params(("id" = i64, Path, description = "Record id"), DetailQuery),
    responses(
        (status = 200, body = DriveDetail),
        (status = 400, description = "Invalid query", body = super::ErrorBody),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody),
        (status = 404, description = "Unknown or inaccessible vehicle or record", body = super::ErrorBody)
    )
)]
pub(crate) async fn drive_detail(
    State(app): State<AppState>,
    Path(id): Path<i64>,
    Query(query): Query<DetailQuery>,
) -> Result<Json<DriveDetail>, ApiError> {
    let max_points = max_points(query.max_points)?;
    let drive = sqlx::query_as::<_, DriveJson>(&drive_select("WHERE d.id = $1"))
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .map_err(internal)?
        .ok_or(ApiError::NotFound)?;
    allow_vehicle(drive.vehicle_id)?;
    let points = sqlx::query_as::<_, PointRow>(
        "SELECT recorded_at, latitude, longitude, speed_kmh, power_kw, battery_level,
                elevation_m, rated_range_km, odometer_km, inside_temp_c, outside_temp_c, source
         FROM positions
         WHERE drive_id = $1
           AND ($2::timestamptz IS NULL OR recorded_at >= $2)
           AND ($3::timestamptz IS NULL OR recorded_at <= $3)
         ORDER BY recorded_at, id",
    )
    .bind(id)
    .bind(drive.start_at)
    .bind(drive.end_at)
    .fetch_all(&app.inner.db)
    .await
    .map_err(internal)?;
    let keys: Vec<_> = points
        .iter()
        .map(|point| (point.recorded_at, point.source == "stream"))
        .collect();
    let points: Vec<PointRow> = points
        .into_iter()
        .zip(super::viz::one_source_mask(&keys))
        .filter_map(|(point, keep)| keep.then_some(point))
        .collect();
    let coords: Vec<[f64; 2]> = points
        .iter()
        .filter_map(|point| Some([point.latitude?, point.longitude?]))
        .collect();
    let route_index = rdp_limit(&coords, max_points);
    let mut route = Vec::new();
    let mut coord_i = 0usize;
    for point in &points {
        if point.latitude.is_some() && point.longitude.is_some() {
            if route_index.binary_search(&coord_i).is_ok() {
                route.push(RoutePoint {
                    recorded_at: point.recorded_at,
                    latitude: point.latitude.unwrap_or(0.0),
                    longitude: point.longitude.unwrap_or(0.0),
                });
            }
            coord_i += 1;
        }
    }
    let temperatures = DriveTemperatures::over(&points);
    let elevation = DriveElevation::over(&points);
    let series_index = stride_indices(points.len(), max_points);
    let series = series_index
        .into_iter()
        .filter_map(|index| points.get(index).map(PointRow::to_series))
        .collect();
    Ok(Json(DriveDetail {
        drive,
        temperatures,
        elevation,
        route,
        series,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/charges",
    tag = "read",
    params(ListQuery),
    responses(
        (status = 200, body = Page<ChargeJson>),
        (status = 400, description = "Invalid query", body = super::ErrorBody),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody)
    )
)]
pub(crate) async fn list_charges(
    State(app): State<AppState>,
    Query(query): Query<ListQuery>,
) -> Result<Json<Page<ChargeJson>>, ApiError> {
    if let Some(id) = query.vehicle_id {
        allow_vehicle(id)?;
    }
    let page = page_params(query.page, query.per_page)?;
    let total: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM charges
         WHERE deleted_at IS NULL
           AND ($1::bigint IS NULL OR vehicle_id = $1)
           AND ($2::timestamptz IS NULL OR start_at >= $2)
           AND ($3::timestamptz IS NULL OR start_at < $3)",
    )
    .bind(query.vehicle_id)
    .bind(query.from)
    .bind(query.to)
    .fetch_one(&app.inner.db)
    .await
    .map_err(internal)?;
    let mut data = sqlx::query_as::<_, ChargeJson>(&charge_select(
        "WHERE ($1::bigint IS NULL OR c.vehicle_id = $1)
           AND ($2::timestamptz IS NULL OR c.start_at >= $2)
           AND ($3::timestamptz IS NULL OR c.start_at < $3)
         ORDER BY c.start_at DESC LIMIT $4 OFFSET $5",
    ))
    .bind(query.vehicle_id)
    .bind(query.from)
    .bind(query.to)
    .bind(page.limit)
    .bind(page.offset)
    .fetch_all(&app.inner.db)
    .await
    .map_err(internal)?;
    data.retain(|row| super::vehicle_visible(row.vehicle_id));
    Ok(Json(Page {
        data,
        page: page.page,
        per_page: page.per_page,
        total: total.0,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/charges/{id}",
    tag = "read",
    params(("id" = i64, Path, description = "Record id")),
    responses(
        (status = 200, body = ChargeDetail),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody),
        (status = 404, description = "Unknown or inaccessible vehicle or record", body = super::ErrorBody)
    )
)]
pub(crate) async fn charge_detail(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<ChargeDetail>, ApiError> {
    let charge = sqlx::query_as::<_, ChargeJson>(&charge_select("WHERE c.id = $1"))
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .map_err(internal)?
        .ok_or(ApiError::NotFound)?;
    allow_vehicle(charge.vehicle_id)?;
    let samples = sqlx::query_as::<_, ChargeSampleJson>(
        "SELECT recorded_at, battery_level, charger_power_kw, charger_voltage, charger_current,
                charge_energy_added_kwh, rated_range_km, ideal_range_km, outside_temp_c
         FROM charge_samples WHERE charge_id = $1 ORDER BY recorded_at",
    )
    .bind(id)
    .fetch_all(&app.inner.db)
    .await
    .map_err(internal)?;
    Ok(Json(ChargeDetail { charge, samples }))
}

#[utoipa::path(
    get,
    path = "/api/v1/stats",
    tag = "read",
    params(StatsQuery),
    responses(
        (status = 200, body = StatsJson),
        (status = 400, description = "Invalid query", body = super::ErrorBody),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody),
        (status = 404, description = "Unknown or inaccessible vehicle or record", body = super::ErrorBody)
    )
)]
pub(crate) async fn stats(
    State(app): State<AppState>,
    Query(query): Query<StatsQuery>,
) -> Result<Json<StatsJson>, ApiError> {
    let Some(vehicle_id) = query.vehicle_id else {
        return Err(ApiError::BadRequest("vehicle_id is required"));
    };
    allow_vehicle(vehicle_id)?;
    let drives: (i64, f64, i64, f64) = sqlx::query_as(
        "SELECT COUNT(*)::bigint,
                COALESCE(SUM(distance_km), 0)::float8,
                COALESCE(SUM(duration_s), 0)::bigint,
                COALESCE(SUM(energy_used_kwh), 0)::float8
         FROM drives
         WHERE vehicle_id = $1 AND end_at IS NOT NULL AND deleted_at IS NULL
           AND ($2::timestamptz IS NULL OR start_at >= $2)
           AND ($3::timestamptz IS NULL OR start_at < $3)",
    )
    .bind(vehicle_id)
    .bind(query.from)
    .bind(query.to)
    .fetch_one(&app.inner.db)
    .await
    .map_err(internal)?;
    let charges: (i64, f64) = sqlx::query_as(
        "SELECT COUNT(*)::bigint, COALESCE(SUM(energy_added_kwh), 0)::float8
         FROM charges
         WHERE vehicle_id = $1 AND end_at IS NOT NULL AND deleted_at IS NULL
           AND ($2::timestamptz IS NULL OR start_at >= $2)
           AND ($3::timestamptz IS NULL OR start_at < $3)",
    )
    .bind(vehicle_id)
    .bind(query.from)
    .bind(query.to)
    .fetch_one(&app.inner.db)
    .await
    .map_err(internal)?;
    Ok(Json(StatsJson {
        vehicle_id,
        from: query.from,
        to: query.to,
        drive_count: drives.0,
        distance_km: drives.1,
        drive_duration_s: drives.2,
        energy_used_kwh: drives.3,
        charge_count: charges.0,
        energy_added_kwh: charges.1,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/geofences",
    tag = "read",
    responses(
        (status = 200, body = Vec<GeofenceJson>),
        (status = 401, description = "Missing or invalid credential", body = super::ErrorBody)
    )
)]
pub(crate) async fn geofences(
    State(app): State<AppState>,
) -> Result<Json<Vec<GeofenceJson>>, ApiError> {
    let rows = sqlx::query_as::<_, GeofenceJson>(
        "SELECT id, name, latitude, longitude, radius_m, billing_type, cost_per_unit, session_fee
         FROM geofences
         WHERE owner_user_id IS NULL OR owner_user_id = $1
         ORDER BY id",
    )
    .bind(super::api_user_id())
    .fetch_all(&app.inner.db)
    .await
    .map_err(internal)?;
    Ok(Json(rows))
}

/// How often an open WebSocket checks that its session or token still holds.
const WS_RECHECK: std::time::Duration = if cfg!(test) {
    std::time::Duration::from_millis(200)
} else {
    std::time::Duration::from_secs(30)
};

pub(crate) async fn ws(
    State(app): State<AppState>,
    upgrade: WebSocketUpgrade,
) -> axum::response::Response {
    let Some(credential) = super::api_credential() else {
        return ApiError::Unauthorized.into_response();
    };
    let allowed = super::api_vehicle_ids();
    let events = app.inner.events.subscribe();
    let live = LiveSocket {
        db: app.inner.db.clone(),
        archive: std::sync::Arc::clone(&app.inner.archive),
        budget_blocked: crate::budget::gate(&app.inner.db, budget_query(&app, Utc::now()))
            .await
            .blocks_vehicle_data(),
        allowed,
        credential,
    };
    upgrade.on_upgrade(move |socket| handle_socket(socket, events, live))
}

struct LiveSocket {
    db: sqlx::PgPool,
    archive: std::sync::Arc<crate::ingest::Archive>,
    budget_blocked: bool,
    allowed: Option<Vec<i64>>,
    credential: crate::identity::Credential,
}

/// Closes the socket once its credential is revoked, expired or signed out.
async fn still_allowed(
    socket: &mut WebSocket,
    db: &sqlx::PgPool,
    credential: &crate::identity::Credential,
) -> bool {
    use axum::extract::ws::{CloseFrame, close_code};
    let (code, reason) = match crate::identity::credential_active(db, credential).await {
        Ok(true) => return true,
        Ok(false) => (close_code::POLICY, "credential no longer valid"),
        Err(err) => {
            tracing::warn!(error = %redact_secrets(&err.to_string()), "websocket credential check failed");
            (close_code::ERROR, "credential check failed")
        }
    };
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
    false
}

async fn handle_socket(
    mut socket: WebSocket,
    mut events: tokio::sync::broadcast::Receiver<crate::persist::LiveEvent>,
    live: LiveSocket,
) {
    let LiveSocket {
        db,
        archive,
        budget_blocked,
        allowed,
        credential,
    } = live;
    let snapshot = format!(
        "SELECT v.vin, v.name, v.model, v.id AS vehicle_id,
                COALESCE(s.activity, 'offline') AS activity, {prefixed}
         FROM vehicles v
         LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
         ORDER BY v.id",
        prefixed = state_columns("s")
    );
    if let Ok(mut rows) = sqlx::query_as::<_, WsSnapshot>(&snapshot)
        .fetch_all(&db)
        .await
    {
        if let Some(ids) = &allowed {
            rows.retain(|row| ids.contains(&row.state.vehicle_id));
        }
        for mut row in rows {
            let fresh = !budget_blocked || telemetry_fresh(&archive, row.state.vehicle_id).await;
            annotate_charge_status(&mut row.state, fresh);
            row.state.data_source = archive.reported_data_source(&row.vin).await.to_owned();
            row.state.telemetry_skip_reason = match &archive.telemetry {
                Some(target) => target.skip_reason(&row.vin).await,
                None => None,
            };
            row.state.telemetry_health = Some(
                archive
                    .vehicle_health(
                        &row.vin,
                        row.state.activity == "asleep",
                        matches!(
                            row.state.activity.as_str(),
                            "online" | "driving" | "charging" | "updating"
                        ),
                    )
                    .await
                    .code()
                    .to_owned(),
            );
            let payload = serde_json::json!({
                "type": "state",
                "vin": row.vin,
                "name": row.name,
                "model": row.model,
            });
            let Ok(mut value) = serde_json::to_value(payload) else {
                return;
            };
            let Ok(state) = serde_json::to_value(&row.state) else {
                return;
            };
            if let (Some(object), Some(state)) = (value.as_object_mut(), state.as_object()) {
                for (key, item) in state {
                    object.insert(key.clone(), item.clone());
                }
            }
            if socket
                .send(Message::Text(value.to_string().into()))
                .await
                .is_err()
            {
                return;
            }
        }
    }
    let mut recheck =
        tokio::time::interval_at(tokio::time::Instant::now() + WS_RECHECK, WS_RECHECK);
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = recheck.tick() => {
                if !still_allowed(&mut socket, &db, &credential).await {
                    break;
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(payload))) => {
                        if socket.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    _ => {}
                }
            }
            event = events.recv() => {
                match event {
                    Ok(event) => {
                        if allowed.as_ref().is_some_and(|ids| !ids.contains(&event.vehicle_id)) {
                            continue;
                        }
                        let Ok(mut value) = serde_json::to_value(&event) else {
                            continue;
                        };
                        if let Some(object) = value.as_object_mut() {
                            object.insert(
                                "data_source".to_owned(),
                                serde_json::Value::String(
                                    archive.reported_data_source(&event.vin).await.to_owned(),
                                ),
                            );
                        }
                        if socket
                            .send(Message::Text(value.to_string().into()))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
}

#[allow(clippy::needless_pass_by_value)]
fn internal(err: sqlx::Error) -> ApiError {
    tracing::error!(error = %redact_secrets(&err.to_string()), "query failed");
    ApiError::Internal
}

struct PageParams {
    page: i64,
    per_page: i64,
    limit: i64,
    offset: i64,
}

fn page_params(page: Option<i64>, per_page: Option<i64>) -> Result<PageParams, ApiError> {
    let page = page.unwrap_or(1);
    let per_page = per_page.unwrap_or(50);
    if page < 1 || per_page < 1 {
        return Err(ApiError::BadRequest("page and per_page must be positive"));
    }
    let per_page = per_page.min(100);
    Ok(PageParams {
        page,
        per_page,
        limit: per_page,
        offset: page.saturating_sub(1).saturating_mul(per_page),
    })
}

fn max_points(value: Option<i64>) -> Result<usize, ApiError> {
    let value = value.unwrap_or(300);
    if value < 2 {
        return Err(ApiError::BadRequest("max_points must be at least 2"));
    }
    Ok(usize::try_from(value.min(2_000)).unwrap_or(2_000))
}

/// One statement for a drive page or one drive.
///
/// Address and geofence names are primary-key lookups (`addresses_pkey`,
/// `geofences_pkey`) from the already limited `drives` rows. The nullable
/// foreign keys do not need their own indexes for this direction, so no
/// migration is required.
pub(crate) fn drive_select(tail: &str) -> String {
    let tail = tail.replacen("WHERE ", "WHERE d.deleted_at IS NULL AND ", 1);
    format!(
        "SELECT d.id, d.vehicle_id, d.start_at, d.end_at, d.distance_km, d.duration_s,
                d.start_battery_level, d.end_battery_level, d.start_rated_range_km, d.end_rated_range_km,
                d.energy_used_kwh, d.max_speed_kmh, d.avg_speed_kmh, d.max_power_kw, d.min_power_kw,
                d.elevation_gain_m, d.elevation_loss_m, d.inside_temp_avg_c, d.outside_temp_avg_c,
                d.start_latitude, d.start_longitude, d.end_latitude, d.end_longitude,
                d.start_address_id, d.end_address_id,
                start_addr.display_name AS start_address,
                end_addr.display_name AS end_address,
                d.start_geofence_id, d.end_geofence_id,
                start_fence.name AS start_geofence,
                end_fence.name AS end_geofence,
                d.note, d.tag, d.source
         FROM drives d
         LEFT JOIN addresses start_addr ON start_addr.id = d.start_address_id
         LEFT JOIN addresses end_addr ON end_addr.id = d.end_address_id
         LEFT JOIN geofences start_fence ON start_fence.id = d.start_geofence_id
         LEFT JOIN geofences end_fence ON end_fence.id = d.end_geofence_id
         {tail}"
    )
}

/// One statement for a charge page or one charge. See [`drive_select`].
pub(crate) fn charge_select(tail: &str) -> String {
    let tail = tail.replacen("WHERE ", "WHERE c.deleted_at IS NULL AND ", 1);
    format!(
        "SELECT c.id, c.vehicle_id, c.start_at, c.end_at, c.energy_added_kwh, c.energy_used_kwh,
                c.start_battery_level, c.end_battery_level, c.start_rated_range_km, c.end_rated_range_km,
                c.latitude, c.longitude, c.is_dc, c.charger_type, c.max_power_kw, c.duration_s, c.cost,
                c.outside_temp_avg_c, c.address_id,
                addr.display_name AS address,
                c.geofence_id,
                fence.name AS geofence,
                c.note, c.source
         FROM charges c
         LEFT JOIN addresses addr ON addr.id = c.address_id
         LEFT JOIN geofences fence ON fence.id = c.geofence_id
         {tail}"
    )
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct ListQuery {
    pub vehicle_id: Option<i64>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub page: Option<i64>,
    pub per_page: Option<i64>,
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct DetailQuery {
    pub max_points: Option<i64>,
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct StatsQuery {
    pub vehicle_id: Option<i64>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct Page<T> {
    pub data: Vec<T>,
    pub page: i64,
    pub per_page: i64,
    pub total: i64,
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub(crate) struct VehicleJson {
    pub id: i64,
    pub vin: String,
    pub name: Option<String>,
    pub model: Option<String>,
    pub exterior_color: Option<String>,
    pub activity: Option<String>,
    pub battery_level: Option<f64>,
    pub rated_range_km: Option<f64>,
    pub odometer_km: Option<f64>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub speed_kmh: Option<f64>,
    pub charger_power_kw: Option<f64>,
    pub last_poll_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    /// Official Tesla render may be fetched at `/api/v1/vehicles/{id}/car.png`.
    /// False when renders are disabled or this model and paint have no official
    /// picture; `car.png` then serves the embedded placeholder silhouette.
    #[sqlx(default)]
    pub car_render: bool,
    /// What the car declares, and the wheel picked in Settings: both shape the render.
    #[serde(skip)]
    #[schema(ignore)]
    #[sqlx(default)]
    wheel_type: Option<String>,
    #[serde(skip)]
    #[schema(ignore)]
    #[sqlx(default)]
    wheel_render: Option<String>,
}

const STATE_FIELDS: &[&str] = &[
    "battery_level",
    "usable_battery_level",
    "rated_range_km",
    "ideal_range_km",
    "est_range_km",
    "odometer_km",
    "latitude",
    "longitude",
    "heading_deg",
    "speed_kmh",
    "power_kw",
    "inside_temp_c",
    "outside_temp_c",
    "climate_on",
    "locked",
    "sentry_mode",
    "charging_state",
    "charger_power_kw",
    "charge_energy_added_kwh",
    "charge_limit_soc",
    "shift_state",
    "is_dc",
    "software_version",
    "update_status",
    "last_poll_at",
    "last_data_at",
    "last_error",
    "updated_at",
    "charger_voltage",
    "charger_current",
    "charge_current_request",
    "charge_port_door_open",
    "charge_port_latch",
    "plugged_in",
    "time_to_full_charge_h",
    "scheduled_charging_start_time",
    "scheduled_charging_mode",
    "scheduled_departure_time",
    "off_peak_charging_enabled",
    "off_peak_hours_end_time",
    "tpms_pressure_fl",
    "tpms_pressure_fr",
    "tpms_pressure_rl",
    "tpms_pressure_rr",
    "tpms_last_seen_fl",
    "tpms_last_seen_fr",
    "tpms_last_seen_rl",
    "tpms_last_seen_rr",
    "tpms_soft_warning_fl",
    "tpms_soft_warning_fr",
    "tpms_soft_warning_rl",
    "tpms_soft_warning_rr",
    "tpms_hard_warning_fl",
    "tpms_hard_warning_fr",
    "tpms_hard_warning_rl",
    "tpms_hard_warning_rr",
    "tpms_rcp_front_bar",
    "tpms_rcp_rear_bar",
    "df",
    "dr",
    "pf",
    "pr",
    "fd_window",
    "fp_window",
    "rd_window",
    "rp_window",
    "ft",
    "rt",
    "is_user_present",
    "elevation_m",
    "battery_heater_on",
    "is_preconditioning",
];

fn state_columns(prefix: &str) -> String {
    STATE_FIELDS
        .iter()
        .map(|field| format!("{prefix}.{field}"))
        .collect::<Vec<_>>()
        .join(", ")
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub(crate) struct StateJson {
    pub vehicle_id: i64,
    pub activity: String,
    pub battery_level: Option<f64>,
    pub usable_battery_level: Option<f64>,
    pub rated_range_km: Option<f64>,
    pub ideal_range_km: Option<f64>,
    pub est_range_km: Option<f64>,
    pub odometer_km: Option<f64>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub heading_deg: Option<f64>,
    pub speed_kmh: Option<f64>,
    pub power_kw: Option<f64>,
    pub inside_temp_c: Option<f64>,
    pub outside_temp_c: Option<f64>,
    pub climate_on: Option<bool>,
    pub locked: Option<bool>,
    pub sentry_mode: Option<bool>,
    pub charging_state: Option<String>,
    pub charger_power_kw: Option<f64>,
    pub charge_energy_added_kwh: Option<f64>,
    pub charge_limit_soc: Option<f64>,
    pub shift_state: Option<String>,
    pub is_dc: Option<bool>,
    pub software_version: Option<String>,
    pub update_status: Option<String>,
    pub last_poll_at: Option<DateTime<Utc>>,
    pub last_data_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub updated_at: Option<DateTime<Utc>>,
    pub charger_voltage: Option<f64>,
    pub charger_current: Option<f64>,
    pub charge_current_request: Option<f64>,
    pub charge_port_door_open: Option<bool>,
    pub charge_port_latch: Option<String>,
    pub plugged_in: Option<bool>,
    pub time_to_full_charge_h: Option<f64>,
    pub scheduled_charging_start_time: Option<i32>,
    pub scheduled_charging_mode: Option<String>,
    pub scheduled_departure_time: Option<i32>,
    pub off_peak_charging_enabled: Option<bool>,
    pub off_peak_hours_end_time: Option<i32>,
    /// `charging`, `plugged`, `unplugged`, or `unknown`. Not a column.
    #[sqlx(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charge_status: Option<String>,
    /// True when `charge_status` is not a fresh cable reading.
    #[sqlx(default)]
    #[serde(default)]
    pub charge_status_stale: bool,
    /// `polling` or `telemetry`. `telemetry` means a message arrived inside `TELEMETRY_FRESH_SECS`.
    #[sqlx(default)]
    #[serde(default = "default_data_source")]
    pub data_source: String,
    /// Why Tesla skipped this VIN on the last config push.
    #[sqlx(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub telemetry_skip_reason: Option<String>,
    /// `ok`, `asleep`, `silent_while_online`, `config_skipped`, `config_missing`,
    /// `retry_scheduled`, `listener_error`, or `tls_rejected`.
    #[sqlx(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub telemetry_health: Option<String>,
    pub tpms_pressure_fl: Option<f64>,
    pub tpms_pressure_fr: Option<f64>,
    pub tpms_pressure_rl: Option<f64>,
    pub tpms_pressure_rr: Option<f64>,
    pub tpms_last_seen_fl: Option<DateTime<Utc>>,
    pub tpms_last_seen_fr: Option<DateTime<Utc>>,
    pub tpms_last_seen_rl: Option<DateTime<Utc>>,
    pub tpms_last_seen_rr: Option<DateTime<Utc>>,
    pub tpms_soft_warning_fl: Option<bool>,
    pub tpms_soft_warning_fr: Option<bool>,
    pub tpms_soft_warning_rl: Option<bool>,
    pub tpms_soft_warning_rr: Option<bool>,
    pub tpms_hard_warning_fl: Option<bool>,
    pub tpms_hard_warning_fr: Option<bool>,
    pub tpms_hard_warning_rl: Option<bool>,
    pub tpms_hard_warning_rr: Option<bool>,
    pub tpms_rcp_front_bar: Option<f64>,
    pub tpms_rcp_rear_bar: Option<f64>,
    pub df: Option<i32>,
    pub dr: Option<i32>,
    pub pf: Option<i32>,
    pub pr: Option<i32>,
    pub fd_window: Option<i32>,
    pub fp_window: Option<i32>,
    pub rd_window: Option<i32>,
    pub rp_window: Option<i32>,
    pub ft: Option<i32>,
    pub rt: Option<i32>,
    pub is_user_present: Option<bool>,
    pub elevation_m: Option<f64>,
    pub battery_heater_on: Option<bool>,
    pub is_preconditioning: Option<bool>,
}

fn annotate_charge_status(state: &mut StateJson, reading_fresh: bool) {
    let published = crate::state::publish_charge(
        state.charging_state.as_deref(),
        state.plugged_in,
        reading_fresh,
    );
    state.charge_status = published.status.map(|status| status.as_str().to_owned());
    state.charge_status_stale = published.stale;
}

fn default_data_source() -> String {
    "polling".to_owned()
}

async fn charge_reading_fresh(app: &AppState, vehicle_id: i64) -> bool {
    let blocked = crate::budget::gate(&app.inner.db, budget_query(app, Utc::now()))
        .await
        .blocks_vehicle_data();
    !blocked || telemetry_fresh(&app.inner.archive, vehicle_id).await
}

pub(super) async fn telemetry_fresh(archive: &crate::ingest::Archive, vehicle_id: i64) -> bool {
    let vin: Option<String> = sqlx::query_scalar("SELECT vin FROM vehicles WHERE id = $1")
        .bind(vehicle_id)
        .fetch_optional(&archive.db)
        .await
        .ok()
        .flatten();
    let Some(vin) = vin else {
        return false;
    };
    let slots = archive.runtimes.lock().await;
    let Some(slot) = slots.get(&vin) else {
        return false;
    };
    let runtime = slot.lock().await;
    runtime
        .last_telemetry
        .is_some_and(|at| at.elapsed() <= archive.telemetry_fresh_for)
}

async fn vehicle_vin(pool: &sqlx::PgPool, id: i64) -> Option<String> {
    sqlx::query_scalar("SELECT vin FROM vehicles WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
}

impl StateJson {
    fn offline(vehicle_id: i64) -> Self {
        Self {
            vehicle_id,
            activity: "offline".to_owned(),
            battery_level: None,
            usable_battery_level: None,
            rated_range_km: None,
            ideal_range_km: None,
            est_range_km: None,
            odometer_km: None,
            latitude: None,
            longitude: None,
            heading_deg: None,
            speed_kmh: None,
            power_kw: None,
            inside_temp_c: None,
            outside_temp_c: None,
            climate_on: None,
            locked: None,
            sentry_mode: None,
            charging_state: None,
            charger_power_kw: None,
            charge_energy_added_kwh: None,
            charge_limit_soc: None,
            shift_state: None,
            is_dc: None,
            software_version: None,
            update_status: None,
            last_poll_at: None,
            last_data_at: None,
            last_error: None,
            updated_at: None,
            charger_voltage: None,
            charger_current: None,
            charge_current_request: None,
            charge_port_door_open: None,
            charge_port_latch: None,
            plugged_in: None,
            time_to_full_charge_h: None,
            scheduled_charging_start_time: None,
            scheduled_charging_mode: None,
            scheduled_departure_time: None,
            off_peak_charging_enabled: None,
            off_peak_hours_end_time: None,
            charge_status: None,
            charge_status_stale: false,
            data_source: default_data_source(),
            telemetry_skip_reason: None,
            telemetry_health: None,
            tpms_pressure_fl: None,
            tpms_pressure_fr: None,
            tpms_pressure_rl: None,
            tpms_pressure_rr: None,
            tpms_last_seen_fl: None,
            tpms_last_seen_fr: None,
            tpms_last_seen_rl: None,
            tpms_last_seen_rr: None,
            tpms_soft_warning_fl: None,
            tpms_soft_warning_fr: None,
            tpms_soft_warning_rl: None,
            tpms_soft_warning_rr: None,
            tpms_hard_warning_fl: None,
            tpms_hard_warning_fr: None,
            tpms_hard_warning_rl: None,
            tpms_hard_warning_rr: None,
            tpms_rcp_front_bar: None,
            tpms_rcp_rear_bar: None,
            df: None,
            dr: None,
            pf: None,
            pr: None,
            fd_window: None,
            fp_window: None,
            rd_window: None,
            rp_window: None,
            ft: None,
            rt: None,
            is_user_present: None,
            elevation_m: None,
            battery_heater_on: None,
            is_preconditioning: None,
        }
    }
}

#[cfg(test)]
pub(crate) async fn snapshot_rows(
    db: &sqlx::PgPool,
) -> Result<Vec<(String, String, Option<f64>, Option<i32>)>, sqlx::Error> {
    let snapshot = format!(
        "SELECT v.vin, v.name, v.model, v.id AS vehicle_id,
                COALESCE(s.activity, 'offline') AS activity, {prefixed}
         FROM vehicles v
         LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
         ORDER BY v.id",
        prefixed = state_columns("s")
    );
    let rows = sqlx::query_as::<_, WsSnapshot>(&snapshot)
        .fetch_all(db)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            (
                row.vin,
                row.state.activity,
                row.state.battery_level,
                row.state.df,
            )
        })
        .collect())
}

#[derive(sqlx::FromRow)]
struct WsSnapshot {
    vin: String,
    name: Option<String>,
    model: Option<String>,
    #[sqlx(flatten)]
    state: StateJson,
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub(crate) struct DriveJson {
    pub id: i64,
    pub vehicle_id: i64,
    pub start_at: DateTime<Utc>,
    pub end_at: Option<DateTime<Utc>>,
    pub distance_km: Option<f64>,
    pub duration_s: Option<i32>,
    pub start_battery_level: Option<f64>,
    pub end_battery_level: Option<f64>,
    pub start_rated_range_km: Option<f64>,
    pub end_rated_range_km: Option<f64>,
    pub energy_used_kwh: Option<f64>,
    pub max_speed_kmh: Option<f64>,
    pub avg_speed_kmh: Option<f64>,
    pub max_power_kw: Option<f64>,
    pub min_power_kw: Option<f64>,
    pub elevation_gain_m: Option<f64>,
    pub elevation_loss_m: Option<f64>,
    pub inside_temp_avg_c: Option<f64>,
    pub outside_temp_avg_c: Option<f64>,
    pub start_latitude: Option<f64>,
    pub start_longitude: Option<f64>,
    pub end_latitude: Option<f64>,
    pub end_longitude: Option<f64>,
    pub start_address_id: Option<i64>,
    pub end_address_id: Option<i64>,
    pub start_address: Option<String>,
    pub end_address: Option<String>,
    pub start_geofence_id: Option<i64>,
    pub end_geofence_id: Option<i64>,
    pub start_geofence: Option<String>,
    pub end_geofence: Option<String>,
    /// Free text note set in the console or Tailsa.
    pub note: Option<String>,
    /// Short label set in the console or Tailsa.
    pub tag: Option<String>,
    /// Where the drive came from (`poll`, `stream`, `telemetry`, `teslamate`, `manual`…).
    pub source: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct DriveDetail {
    #[serde(flatten)]
    pub drive: DriveJson,
    pub temperatures: DriveTemperatures,
    pub elevation: DriveElevation,
    pub route: Vec<RoutePoint>,
    pub series: Vec<SeriesPoint>,
}

/// Lowest and highest altitudes on the drive, in metres, and whether they were
/// measured by the car (`stream`) or estimated from the terrain model.
#[derive(Debug, Default, Serialize, utoipa::ToSchema)]
pub(crate) struct DriveElevation {
    pub min_m: Option<f64>,
    pub max_m: Option<f64>,
    pub origin: Option<ElevationOrigin>,
}

impl DriveElevation {
    fn over(points: &[PointRow]) -> Self {
        let range = extremes(points.iter().filter_map(|point| point.elevation_m));
        let origin = origin_from_sources(
            points
                .iter()
                .filter(|point| point.elevation_m.is_some())
                .map(|point| point.source.as_str()),
        );
        Self {
            min_m: range.map(|(min, _)| min),
            max_m: range.map(|(_, max)| max),
            origin,
        }
    }
}

/// Coldest and warmest readings over every point of the drive, in °C.
///
/// The averages are `inside_temp_avg_c` and `outside_temp_avg_c` on the drive.
/// `null` when no point of the drive carries that temperature.
#[derive(Debug, Default, Serialize, utoipa::ToSchema)]
pub(crate) struct DriveTemperatures {
    pub outside_min_c: Option<f64>,
    pub outside_max_c: Option<f64>,
    pub inside_min_c: Option<f64>,
    pub inside_max_c: Option<f64>,
}

impl DriveTemperatures {
    fn over(points: &[PointRow]) -> Self {
        let outside = extremes(points.iter().filter_map(|point| point.outside_temp_c));
        let inside = extremes(points.iter().filter_map(|point| point.inside_temp_c));
        Self {
            outside_min_c: outside.map(|(min, _)| min),
            outside_max_c: outside.map(|(_, max)| max),
            inside_min_c: inside.map(|(min, _)| min),
            inside_max_c: inside.map(|(_, max)| max),
        }
    }
}

fn extremes(values: impl Iterator<Item = f64>) -> Option<(f64, f64)> {
    values
        .filter(|value| value.is_finite())
        .fold(None, |acc, value| match acc {
            None => Some((value, value)),
            Some((min, max)) => Some((value.min(min), value.max(max))),
        })
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct RoutePoint {
    pub recorded_at: DateTime<Utc>,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct SeriesPoint {
    pub recorded_at: DateTime<Utc>,
    pub speed_kmh: Option<f64>,
    pub power_kw: Option<f64>,
    pub battery_level: Option<f64>,
    pub elevation_m: Option<f64>,
    pub rated_range_km: Option<f64>,
    pub odometer_km: Option<f64>,
    /// Cabin temperature in °C; `null` when the car did not report one.
    pub inside_temp_c: Option<f64>,
    /// Outside temperature in °C; `null` when the car did not report one.
    pub outside_temp_c: Option<f64>,
}

#[derive(sqlx::FromRow)]
struct PointRow {
    recorded_at: DateTime<Utc>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    speed_kmh: Option<f64>,
    power_kw: Option<f64>,
    battery_level: Option<f64>,
    elevation_m: Option<f64>,
    rated_range_km: Option<f64>,
    odometer_km: Option<f64>,
    inside_temp_c: Option<f64>,
    outside_temp_c: Option<f64>,
    source: String,
}

impl PointRow {
    fn to_series(&self) -> SeriesPoint {
        SeriesPoint {
            recorded_at: self.recorded_at,
            speed_kmh: self.speed_kmh,
            power_kw: self.power_kw,
            battery_level: self.battery_level,
            elevation_m: self.elevation_m,
            rated_range_km: self.rated_range_km,
            odometer_km: self.odometer_km,
            inside_temp_c: self.inside_temp_c,
            outside_temp_c: self.outside_temp_c,
        }
    }
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub(crate) struct ChargeJson {
    pub id: i64,
    pub vehicle_id: i64,
    pub start_at: DateTime<Utc>,
    pub end_at: Option<DateTime<Utc>>,
    pub energy_added_kwh: Option<f64>,
    pub energy_used_kwh: Option<f64>,
    pub start_battery_level: Option<f64>,
    pub end_battery_level: Option<f64>,
    pub start_rated_range_km: Option<f64>,
    pub end_rated_range_km: Option<f64>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub is_dc: Option<bool>,
    pub charger_type: Option<String>,
    pub max_power_kw: Option<f64>,
    pub duration_s: Option<i32>,
    pub cost: Option<f64>,
    pub outside_temp_avg_c: Option<f64>,
    pub address_id: Option<i64>,
    pub address: Option<String>,
    pub geofence_id: Option<i64>,
    pub geofence: Option<String>,
    /// Free text note set in the console or Tailsa.
    pub note: Option<String>,
    /// Where the charge came from (`poll`, `telemetry`, `teslamate`, `manual`…).
    pub source: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ChargeDetail {
    #[serde(flatten)]
    pub charge: ChargeJson,
    pub samples: Vec<ChargeSampleJson>,
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub(crate) struct ChargeSampleJson {
    pub recorded_at: DateTime<Utc>,
    pub battery_level: Option<f64>,
    pub charger_power_kw: Option<f64>,
    pub charger_voltage: Option<f64>,
    pub charger_current: Option<f64>,
    pub charge_energy_added_kwh: Option<f64>,
    pub rated_range_km: Option<f64>,
    pub ideal_range_km: Option<f64>,
    pub outside_temp_c: Option<f64>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct StatsJson {
    pub vehicle_id: i64,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub drive_count: i64,
    pub distance_km: f64,
    pub drive_duration_s: i64,
    pub energy_used_kwh: f64,
    pub charge_count: i64,
    pub energy_added_kwh: f64,
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub(crate) struct GeofenceJson {
    pub id: i64,
    pub name: String,
    pub latitude: f64,
    pub longitude: f64,
    pub radius_m: f64,
    pub billing_type: Option<String>,
    pub cost_per_unit: Option<f64>,
    pub session_fee: Option<f64>,
}
