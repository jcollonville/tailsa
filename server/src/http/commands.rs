// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Remote controls: signed vehicle commands (lock, climate, trunks, charge port…) sent through
//! Fleet API `signed_command` with the server's virtual key.
//!
//! Only a signed-in browser session may send one (API tokens stay read-only), for a car the
//! user owns or as an admin. An asleep car is woken first (billable). After a success the
//! stored state is updated at once, so the app shows the change before the next poll.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tesla_fleet_api::FleetClient;
use tesla_vehicle_command::{CommandError, FleetTransport, PrivateKey, Vehicle};
use utoipa::ToSchema;

use super::{ApiError, api_session, vehicle_visible};
use crate::app::AppState;
use crate::ingest::RefreshingToken;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/vehicles/{id}/commands", post(send_command))
        .route("/api/v1/vehicles/{id}/controls", get(controls))
}

/// A remote control. `set_temperature` takes `value` in °C (15–28), `set_charge_limit` in % (50–100).
#[derive(Deserialize, Serialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CommandName {
    Wake,
    Lock,
    Unlock,
    ClimateOn,
    ClimateOff,
    SetTemperature,
    DefrostOn,
    DefrostOff,
    SteeringHeaterOn,
    SteeringHeaterOff,
    SentryOn,
    SentryOff,
    OpenFrunk,
    ActuateTrunk,
    OpenChargePort,
    CloseChargePort,
    ChargeStart,
    ChargeStop,
    SetChargeLimit,
    VentWindows,
    CloseWindows,
    Honk,
    FlashLights,
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct CommandJson {
    pub command: CommandName,
    /// Temperature (°C) or charge limit (%), for the commands that take one.
    #[serde(default)]
    pub value: Option<f64>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct CommandResultJson {
    /// The car was asleep and had to be woken first.
    pub woke: bool,
}

/// Whether this user can send commands to the car, and why not.
#[derive(Serialize, ToSchema)]
pub(crate) struct ControlsJson {
    pub available: bool,
    /// `read_only` (viewer access or an API token), `no_key` (no virtual key on the server)
    /// or `not_connected` (no Tesla sign-in); absent when available.
    pub reason: Option<&'static str>,
    /// What the car reports for the controls that have a state.
    pub locked: Option<bool>,
    pub sentry: Option<bool>,
    pub climate_on: Option<bool>,
    pub inside_temp_c: Option<f64>,
    pub charge_limit_pct: Option<f64>,
    pub charging: bool,
    pub plugged_in: Option<bool>,
    pub charge_port_open: Option<bool>,
    pub preconditioning: Option<bool>,
    /// Any window open.
    pub windows_open: Option<bool>,
    pub frunk_open: Option<bool>,
    pub trunk_open: Option<bool>,
}

/// Errors the app words: a machine code, or `refused: <car's reason>`.
fn refuse(code: &str) -> ApiError {
    ApiError::Rejected(code.to_owned())
}

/// The user may drive the car's controls: an admin, or an owner of this car.
async fn can_control(
    app: &AppState,
    user_id: i64,
    admin: bool,
    vehicle: i64,
) -> Result<bool, ApiError> {
    if admin {
        return Ok(true);
    }
    let role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM vehicle_access WHERE user_id = $1 AND vehicle_id = $2",
    )
    .bind(user_id)
    .bind(vehicle)
    .fetch_optional(&app.inner.db)
    .await
    .map_err(|_| ApiError::Internal)?;
    Ok(role.as_deref() == Some("owner"))
}

async fn availability(app: &AppState, vehicle: i64) -> Option<&'static str> {
    let Some(session) = api_session() else {
        return Some("read_only");
    };
    match can_control(app, session.user_id, session.admin, vehicle).await {
        Ok(true) => {}
        _ => return Some("read_only"),
    }
    if !app.inner.config.private_key_path.is_file() {
        return Some("no_key");
    }
    if !app.inner.fleet_store.public_view().await.present {
        return Some("not_connected");
    }
    None
}

#[derive(sqlx::FromRow)]
struct ControlState {
    locked: Option<bool>,
    sentry_mode: Option<bool>,
    climate_on: Option<bool>,
    inside_temp_c: Option<f64>,
    charge_limit_soc: Option<f64>,
    charging_state: Option<String>,
    plugged_in: Option<bool>,
    charge_port_door_open: Option<bool>,
    is_preconditioning: Option<bool>,
    fd_window: Option<i32>,
    fp_window: Option<i32>,
    rd_window: Option<i32>,
    rp_window: Option<i32>,
    ft: Option<i32>,
    rt: Option<i32>,
}

#[utoipa::path(get, path = "/api/v1/vehicles/{id}/controls", tag = "read",
    params(("id" = i64, Path, description = "Vehicle id")),
    responses((status = 200, body = ControlsJson), (status = 404, body = super::ErrorBody)))]
pub(crate) async fn controls(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<ControlsJson>, ApiError> {
    if id <= 0 || !vehicle_visible(id) {
        return Err(ApiError::NotFound);
    }
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM vehicles WHERE id = $1")
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .map_err(|_| ApiError::Internal)?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    let state: Option<ControlState> = sqlx::query_as(
        "SELECT locked, sentry_mode, climate_on, inside_temp_c, charge_limit_soc, charging_state,
                plugged_in, charge_port_door_open, is_preconditioning,
                fd_window, fp_window, rd_window, rp_window, ft, rt
         FROM vehicle_state WHERE vehicle_id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .map_err(|_| ApiError::Internal)?;
    let reason = availability(&app, id).await;
    let open = |value: Option<i32>| value.map(|v| v != 0);
    Ok(Json(match state {
        Some(s) => {
            let windows = [s.fd_window, s.fp_window, s.rd_window, s.rp_window];
            ControlsJson {
                available: reason.is_none(),
                reason,
                locked: s.locked,
                sentry: s.sentry_mode,
                climate_on: s.climate_on,
                inside_temp_c: s.inside_temp_c,
                charge_limit_pct: s.charge_limit_soc,
                charging: s.charging_state.as_deref() == Some("Charging"),
                plugged_in: s.plugged_in,
                charge_port_open: s.charge_port_door_open,
                preconditioning: s.is_preconditioning,
                windows_open: windows
                    .iter()
                    .any(Option::is_some)
                    .then(|| windows.iter().any(|w| w.is_some_and(|v| v != 0))),
                frunk_open: open(s.ft),
                trunk_open: open(s.rt),
            }
        }
        None => ControlsJson {
            available: reason.is_none(),
            reason,
            locked: None,
            sentry: None,
            climate_on: None,
            inside_temp_c: None,
            charge_limit_pct: None,
            charging: false,
            plugged_in: None,
            charge_port_open: None,
            preconditioning: None,
            windows_open: None,
            frunk_open: None,
            trunk_open: None,
        },
    }))
}

/// Checks the value of the commands that take one.
fn checked(command: CommandName, value: Option<f64>) -> Result<Option<f64>, ApiError> {
    let range = match command {
        CommandName::SetTemperature => 15.0..=28.0,
        CommandName::SetChargeLimit => 50.0..=100.0,
        _ => return Ok(None),
    };
    match value {
        Some(v) if v.is_finite() && range.contains(&v) => Ok(Some(v)),
        _ => Err(ApiError::BadRequest("value out of range")),
    }
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/commands", tag = "write",
    params(("id" = i64, Path, description = "Vehicle id")), request_body = CommandJson,
    responses(
        (status = 200, body = CommandResultJson),
        (status = 403, body = super::ErrorBody, description = "Viewer access or API token"),
        (status = 404, body = super::ErrorBody),
        (status = 422, body = super::ErrorBody,
            description = "`no_key`, `not_connected`, `key_not_paired`, `vehicle_unavailable`, `busy`, `failed` or `refused: <reason>`")
    ))]
pub(crate) async fn send_command(
    State(app): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<CommandJson>,
) -> Result<Json<CommandResultJson>, ApiError> {
    let session = api_session().ok_or(ApiError::Forbidden)?;
    if id <= 0 || !vehicle_visible(id) {
        return Err(ApiError::NotFound);
    }
    let vin: Option<String> = sqlx::query_scalar("SELECT vin FROM vehicles WHERE id = $1")
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .map_err(|_| ApiError::Internal)?;
    let Some(vin) = vin else {
        return Err(ApiError::NotFound);
    };
    if !can_control(&app, session.user_id, session.admin, id).await? {
        return Err(ApiError::Forbidden);
    }
    let value = checked(body.command, body.value)?;
    match availability(&app, id).await {
        None => {}
        Some(code) => return Err(refuse(code)),
    }
    let key =
        PrivateKey::read_file(&app.inner.config.private_key_path).map_err(|_| refuse("no_key"))?;
    let token = RefreshingToken::new(Arc::clone(&app.inner.session), app.inner.debug.clone());
    let client =
        FleetClient::for_region(app.inner.config.region, token).map_err(|_| ApiError::Internal)?;
    let transport = FleetTransport::new(client, vin).map_err(|_| refuse("failed"))?;
    let mut car = Vehicle::new(transport, key).map_err(|_| refuse("no_key"))?;

    let outcome = run(&mut car, body.command, value).await;
    let detail = serde_json::json!({ "vehicle_id": id, "command": body.command, "value": value });
    match outcome {
        Ok(woke) => {
            remember(&app, id, body.command, value).await;
            crate::identity::audit(
                &app.inner.db,
                Some(session.user_id),
                "vehicle.command",
                "ok",
                &detail.to_string(),
            )
            .await;
            Ok(Json(CommandResultJson { woke }))
        }
        Err(err) => {
            let code = error_code(&err);
            tracing::warn!(vehicle = id, command = ?body.command, error = %err, "vehicle command failed");
            crate::identity::audit(
                &app.inner.db,
                Some(session.user_id),
                "vehicle.command",
                &code,
                &detail.to_string(),
            )
            .await;
            Err(ApiError::Rejected(code))
        }
    }
}

/// Sends the command; an asleep car is woken (and waited for) once, then the command retried.
async fn run<T>(
    car: &mut Vehicle<T>,
    command: CommandName,
    value: Option<f64>,
) -> Result<bool, CommandError>
where
    T: tesla_vehicle_command::CommandTransport,
{
    if command == CommandName::Wake {
        wake(car).await?;
        return Ok(true);
    }
    match dispatch(car, command, value).await {
        Err(err) if unavailable(&err) => {
            wake(car).await?;
            dispatch(car, command, value).await.map(|()| true)
        }
        other => other.map(|()| false),
    }
}

fn unavailable(err: &CommandError) -> bool {
    matches!(err, CommandError::Fleet(fleet) if fleet.is_device_unavailable())
}

/// Wakes the car and waits up to about 40 s for it to come online.
async fn wake<T>(car: &Vehicle<T>) -> Result<(), CommandError>
where
    T: tesla_vehicle_command::CommandTransport,
{
    for attempt in 0..8 {
        if car.wake().await?.online {
            return Ok(());
        }
        if attempt < 7 {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
    Err(CommandError::Busy)
}

#[allow(clippy::cast_possible_truncation)]
async fn dispatch<T>(
    car: &mut Vehicle<T>,
    command: CommandName,
    value: Option<f64>,
) -> Result<(), CommandError>
where
    T: tesla_vehicle_command::CommandTransport,
{
    match command {
        CommandName::Wake => Ok(()),
        CommandName::Lock => car.lock().await,
        CommandName::Unlock => car.unlock().await,
        CommandName::ClimateOn => car.climate_on().await,
        CommandName::ClimateOff => car.climate_off().await,
        CommandName::SetTemperature => {
            let celsius = value.unwrap_or(21.0) as f32;
            car.set_temperatures(celsius, celsius).await
        }
        CommandName::DefrostOn => car.set_defrost(true).await,
        CommandName::DefrostOff => car.set_defrost(false).await,
        CommandName::SteeringHeaterOn => car.set_steering_wheel_heater(true).await,
        CommandName::SteeringHeaterOff => car.set_steering_wheel_heater(false).await,
        CommandName::SentryOn => car.set_sentry_mode(true).await,
        CommandName::SentryOff => car.set_sentry_mode(false).await,
        CommandName::OpenFrunk => car.open_front_trunk().await,
        CommandName::ActuateTrunk => car.actuate_rear_trunk().await,
        CommandName::OpenChargePort => car.charge_port(true).await,
        CommandName::CloseChargePort => car.charge_port(false).await,
        CommandName::ChargeStart => car.charge_start().await,
        CommandName::ChargeStop => car.charge_stop().await,
        CommandName::SetChargeLimit => {
            car.set_charge_limit(value.unwrap_or(80.0).round() as i32)
                .await
        }
        CommandName::VentWindows => car.windows(true).await,
        CommandName::CloseWindows => car.windows(false).await,
        CommandName::Honk => car.honk().await,
        CommandName::FlashLights => car.flash_lights().await,
    }
}

fn error_code(err: &CommandError) -> String {
    match err {
        CommandError::KeyNotPaired | CommandError::Whitelist(_) => "key_not_paired".to_owned(),
        CommandError::Busy => "busy".to_owned(),
        CommandError::Fleet(fleet) if fleet.is_device_unavailable() => {
            "vehicle_unavailable".to_owned()
        }
        CommandError::Fleet(fleet) if fleet.is_forbidden() => "not_connected".to_owned(),
        CommandError::Nominal { reason, .. } => format!("refused: {reason}"),
        _ => "failed".to_owned(),
    }
}

/// Stores what the command changed, so the app shows it before the next poll confirms it.
async fn remember(app: &AppState, id: i64, command: CommandName, value: Option<f64>) {
    let (column, sql_value): (&str, Option<f64>) = match command {
        CommandName::Lock => ("locked = true", None),
        CommandName::Unlock => ("locked = false", None),
        CommandName::ClimateOn => ("climate_on = true", None),
        CommandName::ClimateOff => ("climate_on = false", None),
        CommandName::SentryOn => ("sentry_mode = true", None),
        CommandName::SentryOff => ("sentry_mode = false", None),
        CommandName::OpenChargePort => ("charge_port_door_open = true", None),
        CommandName::CloseChargePort => ("charge_port_door_open = false", None),
        CommandName::DefrostOn => ("is_preconditioning = true", None),
        CommandName::DefrostOff => ("is_preconditioning = false", None),
        CommandName::SetChargeLimit => ("charge_limit_soc = $2", value),
        _ => return,
    };
    let sql =
        format!("UPDATE vehicle_state SET {column}, updated_at = now() WHERE vehicle_id = $1");
    let query = sqlx::query(&sql).bind(id);
    let query = match sql_value {
        Some(v) => query.bind(v),
        None => query,
    };
    if let Err(err) = query.execute(&app.inner.db).await {
        tracing::warn!(vehicle = id, error = %err, "could not store the command's effect");
    }
}
