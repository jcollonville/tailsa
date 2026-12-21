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

use super::wake::WakeStatus;
use super::{ApiError, api_session, vehicle_visible};
use crate::app::AppState;
use crate::ingest::RefreshingToken;
use crate::persist::Assumed;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/vehicles/{id}/commands", post(send_command))
        .route("/api/v1/vehicles/{id}/wake", post(wake_vehicle))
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

/// What a pull-to-refresh learned about the car.
#[derive(Serialize, ToSchema)]
pub(crate) struct WakeJson {
    pub status: WakeStatus,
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
    /// Driver setpoint in °C. `null` until the car or a temperature command reports one.
    pub driver_temp_c: Option<f64>,
    pub charge_limit_pct: Option<f64>,
    pub charging: bool,
    pub plugged_in: Option<bool>,
    pub charge_port_open: Option<bool>,
    pub preconditioning: Option<bool>,
    /// Any window open.
    pub windows_open: Option<bool>,
    pub frunk_open: Option<bool>,
    pub trunk_open: Option<bool>,
    /// Seconds since the car confirmed each value above.
    pub age_s: ControlAges,
}

/// Seconds since the car itself last reported each control state (telemetry or `vehicle_data`).
/// `null`: never confirmed, the value was assumed after a command or inferred (car asleep).
#[derive(Serialize, ToSchema, sqlx::FromRow, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ControlAges {
    pub locked: Option<i32>,
    pub sentry: Option<i32>,
    pub climate_on: Option<i32>,
    pub preconditioning: Option<i32>,
    pub charge_port_open: Option<i32>,
    pub charging: Option<i32>,
    pub charge_limit_pct: Option<i32>,
    pub plugged_in: Option<i32>,
    /// The oldest of the four windows.
    pub windows_open: Option<i32>,
    pub frunk_open: Option<i32>,
    pub trunk_open: Option<i32>,
}

/// Ages are computed by the database clock at read time, so they need no time-zone handling.
const CONTROL_AGES_SQL: &str = "SELECT
        floor(extract(epoch FROM now() - locked_seen_at))::int AS locked,
        floor(extract(epoch FROM now() - sentry_mode_seen_at))::int AS sentry,
        floor(extract(epoch FROM now() - climate_on_seen_at))::int AS climate_on,
        floor(extract(epoch FROM now() - is_preconditioning_seen_at))::int AS preconditioning,
        floor(extract(epoch FROM now() - charge_port_door_open_seen_at))::int AS charge_port_open,
        floor(extract(epoch FROM now() - charging_state_seen_at))::int AS charging,
        floor(extract(epoch FROM now() - charge_limit_soc_seen_at))::int AS charge_limit_pct,
        floor(extract(epoch FROM now() - plugged_in_seen_at))::int AS plugged_in,
        floor(extract(epoch FROM now() - LEAST(fd_window_seen_at, fp_window_seen_at,
            rd_window_seen_at, rp_window_seen_at)))::int AS windows_open,
        floor(extract(epoch FROM now() - ft_seen_at))::int AS frunk_open,
        floor(extract(epoch FROM now() - rt_seen_at))::int AS trunk_open
    FROM vehicle_state WHERE vehicle_id = $1";

/// Control ages for one car; all unknown without a state row. A reading stamped slightly ahead
/// of the database clock (car clock skew) is 0 s old.
pub(crate) async fn control_ages(
    db: &sqlx::PgPool,
    vehicle: i64,
) -> Result<ControlAges, sqlx::Error> {
    let ages: Option<ControlAges> = sqlx::query_as(CONTROL_AGES_SQL)
        .bind(vehicle)
        .fetch_optional(db)
        .await?;
    let clamp = |age: Option<i32>| age.map(|seconds| seconds.max(0));
    Ok(ages.map_or_else(ControlAges::default, |a| ControlAges {
        locked: clamp(a.locked),
        sentry: clamp(a.sentry),
        climate_on: clamp(a.climate_on),
        preconditioning: clamp(a.preconditioning),
        charge_port_open: clamp(a.charge_port_open),
        charging: clamp(a.charging),
        charge_limit_pct: clamp(a.charge_limit_pct),
        plugged_in: clamp(a.plugged_in),
        windows_open: clamp(a.windows_open),
        frunk_open: clamp(a.frunk_open),
        trunk_open: clamp(a.trunk_open),
    }))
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
    driver_temp_c: Option<f64>,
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
        "SELECT locked, sentry_mode, climate_on, inside_temp_c, driver_temp_c, charge_limit_soc, charging_state,
                plugged_in, charge_port_door_open, is_preconditioning,
                fd_window, fp_window, rd_window, rp_window, ft, rt
         FROM vehicle_state WHERE vehicle_id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .map_err(|_| ApiError::Internal)?;
    let age_s = control_ages(&app.inner.db, id)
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
                driver_temp_c: s.driver_temp_c,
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
                age_s,
            }
        }
        None => ControlsJson {
            available: reason.is_none(),
            reason,
            locked: None,
            sentry: None,
            climate_on: None,
            inside_temp_c: None,
            driver_temp_c: None,
            charge_limit_pct: None,
            charging: false,
            plugged_in: None,
            charge_port_open: None,
            preconditioning: None,
            windows_open: None,
            frunk_open: None,
            trunk_open: None,
            age_s,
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
    let transport = FleetTransport::new(client, vin.clone()).map_err(|_| refuse("failed"))?;
    let mut car = Vehicle::new(transport, key).map_err(|_| refuse("no_key"))?;

    let outcome = run(&mut car, body.command, value).await;
    let detail = serde_json::json!({ "vehicle_id": id, "command": body.command, "value": value });
    match outcome {
        Ok(woke) => {
            remember(&app, id, &vin, body.command, value).await;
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

/// Wakes the car and waits up to about 35 s for it to come online (8 tries, 5 s apart).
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

/// The states in which the car is awake without being asked: no `wake_up` is spent on it.
fn awake_without_asking(activity: Option<&str>) -> bool {
    matches!(activity, Some("driving" | "charging" | "updating"))
}

/// Maps the bounded wake onto what the app shows.
async fn wake_status<T>(car: &Vehicle<T>) -> WakeStatus
where
    T: tesla_vehicle_command::CommandTransport,
{
    match wake(car).await {
        Ok(()) => WakeStatus::Online,
        Err(CommandError::Busy) => WakeStatus::AsleepTimeout,
        Err(err) => {
            tracing::warn!(error = %err, "pull-to-refresh wake failed");
            WakeStatus::Error
        }
    }
}

/// The wake behind one pull-to-refresh: skipped for a car known to be awake, otherwise Fleet
/// API `wake_up` through the same client and token handling as the commands.
async fn wake_task(app: AppState, id: i64, vin: String) -> WakeStatus {
    let activity: Option<String> =
        sqlx::query_scalar("SELECT activity FROM vehicle_state WHERE vehicle_id = $1")
            .bind(id)
            .fetch_optional(&app.inner.db)
            .await
            .ok()
            .flatten();
    if awake_without_asking(activity.as_deref()) {
        return WakeStatus::Online;
    }
    let Ok(key) = PrivateKey::read_file(&app.inner.config.private_key_path) else {
        return WakeStatus::Error;
    };
    let token = RefreshingToken::new(Arc::clone(&app.inner.session), app.inner.debug.clone());
    let Ok(client) = FleetClient::for_region(app.inner.config.region, token) else {
        return WakeStatus::Error;
    };
    let Ok(transport) = FleetTransport::new(client, vin) else {
        return WakeStatus::Error;
    };
    match Vehicle::new(transport, key) {
        Ok(car) => wake_status(&car).await,
        Err(_) => WakeStatus::Error,
    }
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/wake", tag = "write",
    params(("id" = i64, Path, description = "Vehicle id")),
    responses(
        (status = 200, body = WakeJson,
            description = "`online`, `asleep_timeout` (still not answering after about 35 s) or `error`. \
                At most one `wake_up` per car every 30 s: pulls at the same time share one, and a pull \
                within 30 s of the last gets its answer. An `online` answer also asks for a fresh \
                `vehicle_data` read."),
        (status = 403, body = super::ErrorBody, description = "Viewer access or API token"),
        (status = 404, body = super::ErrorBody),
        (status = 422, body = super::ErrorBody, description = "`no_key` or `not_connected`")
    ))]
pub(crate) async fn wake_vehicle(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<WakeJson>, ApiError> {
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
    if let Some(code) = availability(&app, id).await {
        return Err(refuse(code));
    }
    let status = app
        .inner
        .wakes
        .run(id, wake_task(app.clone(), id, vin.clone()))
        .await;
    if status == WakeStatus::Online {
        app.inner
            .archive
            .rereads
            .schedule_after_wake(&vin, tokio::time::Instant::now());
        nudge_poller(&app, &vin).await;
    }
    crate::identity::audit(
        &app.inner.db,
        Some(session.user_id),
        "vehicle.wake",
        status.code(),
        &serde_json::json!({ "vehicle_id": id }).to_string(),
    )
    .await;
    Ok(Json(WakeJson { status }))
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

/// What a command is expected to change. `None`: nothing stored changes (honk, lights, wake,
/// steering heater), so the car is not read back either. `set_temperature` stores the setpoint
/// and schedules the same read-back as the other commands.
fn assumed(command: CommandName, value: Option<f64>) -> Option<Assumed> {
    let on = |flag: bool| Some(flag);
    let effect = match command {
        CommandName::Lock | CommandName::Unlock => Assumed {
            locked: on(command == CommandName::Lock),
            ..Assumed::default()
        },
        CommandName::ClimateOn => Assumed {
            climate_on: on(true),
            ..Assumed::default()
        },
        // HVAC off also ends preconditioning.
        CommandName::ClimateOff => Assumed {
            climate_on: on(false),
            is_preconditioning: on(false),
            ..Assumed::default()
        },
        CommandName::DefrostOn => Assumed {
            climate_on: on(true),
            is_preconditioning: on(true),
            ..Assumed::default()
        },
        CommandName::DefrostOff => Assumed {
            is_preconditioning: on(false),
            ..Assumed::default()
        },
        CommandName::SentryOn | CommandName::SentryOff => Assumed {
            sentry_mode: on(command == CommandName::SentryOn),
            ..Assumed::default()
        },
        CommandName::OpenChargePort | CommandName::CloseChargePort => Assumed {
            charge_port_door_open: on(command == CommandName::OpenChargePort),
            ..Assumed::default()
        },
        CommandName::SetChargeLimit => Assumed {
            charge_limit_soc: value,
            ..Assumed::default()
        },
        CommandName::SetTemperature => Assumed {
            driver_temp_c: value,
            ..Assumed::default()
        },
        CommandName::VentWindows | CommandName::CloseWindows => Assumed {
            windows: Some(i32::from(command == CommandName::VentWindows)),
            ..Assumed::default()
        },
        CommandName::OpenFrunk => Assumed {
            ft: Some(1),
            ..Assumed::default()
        },
        CommandName::ActuateTrunk => Assumed {
            toggle_rt: true,
            ..Assumed::default()
        },
        // Charging is not assumed (the car may refuse to start), only read back.
        CommandName::ChargeStart | CommandName::ChargeStop => Assumed::default(),
        CommandName::Wake
        | CommandName::SteeringHeaterOn
        | CommandName::SteeringHeaterOff
        | CommandName::Honk
        | CommandName::FlashLights => return None,
    };
    Some(effect)
}

/// Shows a successful command's effect at once (row and pushed frame, as assumed values), then
/// asks the poller to read the car back about 10 s and 30 s later.
async fn remember(app: &AppState, id: i64, vin: &str, command: CommandName, value: Option<f64>) {
    let Some(effect) = assumed(command, value) else {
        return;
    };
    let archive = &app.inner.archive;
    let slot = archive.runtimes.lock().await.get(vin).cloned();
    if effect != Assumed::default()
        && let Err(err) = crate::persist::remember_assumed(
            &app.inner.db,
            slot.as_deref(),
            &app.inner.events,
            id,
            &effect,
        )
        .await
    {
        tracing::warn!(vehicle = id, error = %err, "could not store the command's effect");
    }
    archive.rereads.schedule(vin, tokio::time::Instant::now());
    nudge_poller(app, vin).await;
}

/// Pulls the poller's next cycle for this car forward to its earliest planned re-read.
async fn nudge_poller(app: &AppState, vin: &str) {
    let archive = &app.inner.archive;
    let slot = archive.runtimes.lock().await.get(vin).cloned();
    if let (Some(slot), Some(next)) = (slot, archive.rereads.next(vin)) {
        let mut runtime = slot.lock().await;
        runtime.next_due = runtime.next_due.min(next);
    }
    archive.gps.notify();
}

/// What a command changes in the stored and pushed state, and what it leaves to the car.
#[cfg(test)]
mod control_state_tests {
    use chrono::Utc;

    use super::{CommandName, remember};
    use crate::app::test_state;
    use crate::persist::{VehicleIdentity, resting_observation};
    use crate::state::{Observation, Presence};
    use crate::test_util::TestDb;

    const VIN: &str = "5YJ3E1EA0SF000001";

    fn identity() -> VehicleIdentity<'static> {
        VehicleIdentity {
            vin: VIN,
            tesla_id: None,
            legacy_vehicle_id: None,
            name: None,
        }
    }

    async fn climate_in_db(db: &TestDb, car: i64) -> Option<bool> {
        sqlx::query_scalar("SELECT climate_on FROM vehicle_state WHERE vehicle_id = $1")
            .bind(car)
            .fetch_one(&db.pool)
            .await
            .unwrap()
    }

    /// A poll says climate is off; Tailsa turns it on. The next telemetry frame pushed to the
    /// WebSocket and MQTT must carry the same value as the API row.
    #[tokio::test]
    async fn the_pushed_frame_follows_the_stored_state_after_a_command() {
        let Some(db) = TestDb::migrated("control_frame").await else {
            return;
        };
        let state = test_state(db.pool.clone()).await;
        let car = crate::http::contract_tests::vehicle(&db, VIN, "Faucon").await;
        let archive = &state.inner.archive;
        let mut events = state.inner.events.subscribe();

        let mut poll = Observation::at(Utc::now(), Presence::Online);
        poll.climate_on = Some(false);
        poll.seen.climate_on = Some(poll.at);
        poll.battery_level = Some(50.0);
        crate::ingest::apply_for_vin(archive, VIN, identity(), poll, true, false)
            .await
            .unwrap();
        while events.try_recv().is_ok() {}
        remember(&state, car, VIN, CommandName::ClimateOn, None).await;
        assert_eq!(climate_in_db(&db, car).await, Some(true));
        let pushed = events
            .try_recv()
            .expect("the command's effect is pushed at once");
        assert_eq!(pushed.climate_on, Some(true));

        let mut telemetry = Observation::at(Utc::now(), Presence::Online);
        telemetry.battery_level = Some(51.0);
        crate::ingest::apply_for_vin(archive, VIN, identity(), telemetry, true, true)
            .await
            .unwrap();
        let mut last = None;
        while let Ok(event) = events.try_recv() {
            last = Some(event);
        }
        assert_eq!(last.expect("an event was pushed").climate_on, Some(true));
    }

    /// A sleeping car is not heating: the row and the frame both say climate off.
    #[tokio::test]
    async fn a_car_that_fell_asleep_does_not_keep_climate_on() {
        let Some(db) = TestDb::migrated("control_asleep").await else {
            return;
        };
        let state = test_state(db.pool.clone()).await;
        let car = crate::http::contract_tests::vehicle(&db, VIN, "Faucon").await;
        let archive = &state.inner.archive;
        let mut events = state.inner.events.subscribe();

        let mut poll = Observation::at(Utc::now(), Presence::Online);
        poll.climate_on = Some(true);
        poll.is_preconditioning = Some(true);
        poll.seen.climate_on = Some(poll.at);
        crate::ingest::apply_for_vin(archive, VIN, identity(), poll, true, false)
            .await
            .unwrap();
        let asleep = resting_observation(Utc::now(), Presence::Asleep);
        crate::ingest::apply_for_vin(archive, VIN, identity(), asleep, false, false)
            .await
            .unwrap();
        assert_eq!(climate_in_db(&db, car).await, Some(false));
        let preconditioning: Option<bool> = sqlx::query_scalar(
            "SELECT is_preconditioning FROM vehicle_state WHERE vehicle_id = $1",
        )
        .bind(car)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(preconditioning, Some(false));
        let mut last = None;
        while let Ok(event) = events.try_recv() {
            last = Some(event);
        }
        assert_eq!(last.expect("pushed").climate_on, Some(false));
    }

    /// Windows, frunk and trunk are remembered too; nothing a command writes counts as seen.
    #[tokio::test]
    async fn openings_are_remembered_as_assumed_values() {
        let Some(db) = TestDb::migrated("control_openings").await else {
            return;
        };
        let state = test_state(db.pool.clone()).await;
        let car = crate::http::contract_tests::vehicle(&db, VIN, "Faucon").await;
        let mut poll = Observation::at(Utc::now(), Presence::Online);
        for (value, seen) in [
            (&mut poll.fd_window, &mut poll.seen.fd_window),
            (&mut poll.fp_window, &mut poll.seen.fp_window),
            (&mut poll.rd_window, &mut poll.seen.rd_window),
            (&mut poll.rp_window, &mut poll.seen.rp_window),
            (&mut poll.ft, &mut poll.seen.ft),
            (&mut poll.rt, &mut poll.seen.rt),
        ] {
            *value = Some(0);
            *seen = Some(Utc::now());
        }
        crate::ingest::apply_for_vin(&state.inner.archive, VIN, identity(), poll, true, false)
            .await
            .unwrap();
        let read = || async {
            sqlx::query_as::<_, (Option<i32>, Option<i32>, Option<i32>, Option<i32>, Option<i32>, Option<i32>)>(
                "SELECT fd_window, fp_window, rd_window, rp_window, ft, rt FROM vehicle_state WHERE vehicle_id = $1",
            )
            .bind(car)
            .fetch_one(&db.pool)
            .await
            .unwrap()
        };
        let seen_before: Vec<Option<chrono::DateTime<Utc>>> = sqlx::query_scalar(
            "SELECT unnest(ARRAY[fd_window_seen_at, ft_seen_at, rt_seen_at, sentry_mode_seen_at])
             FROM vehicle_state WHERE vehicle_id = $1",
        )
        .bind(car)
        .fetch_all(&db.pool)
        .await
        .unwrap();

        remember(&state, car, VIN, CommandName::VentWindows, None).await;
        remember(&state, car, VIN, CommandName::OpenFrunk, None).await;
        remember(&state, car, VIN, CommandName::ActuateTrunk, None).await;
        remember(&state, car, VIN, CommandName::SentryOn, None).await;
        assert_eq!(
            read().await,
            (Some(1), Some(1), Some(1), Some(1), Some(1), Some(1))
        );
        remember(&state, car, VIN, CommandName::CloseWindows, None).await;
        remember(&state, car, VIN, CommandName::ActuateTrunk, None).await;
        assert_eq!(
            read().await,
            (Some(0), Some(0), Some(0), Some(0), Some(1), Some(0))
        );

        let seen_after: Vec<Option<chrono::DateTime<Utc>>> = sqlx::query_scalar(
            "SELECT unnest(ARRAY[fd_window_seen_at, ft_seen_at, rt_seen_at, sentry_mode_seen_at])
             FROM vehicle_state WHERE vehicle_id = $1",
        )
        .bind(car)
        .fetch_all(&db.pool)
        .await
        .unwrap();
        assert_eq!(seen_after, seen_before, "a command never confirms a state");
    }

    /// A command that changes a state asks the poller for two `vehicle_data` re-reads.
    #[tokio::test]
    async fn a_command_schedules_the_rereads() {
        let Some(db) = TestDb::migrated("control_rereads").await else {
            return;
        };
        let state = test_state(db.pool.clone()).await;
        let car = crate::http::contract_tests::vehicle(&db, VIN, "Faucon").await;
        remember(&state, car, VIN, CommandName::Honk, None).await;
        assert!(
            state.inner.archive.rereads.next(VIN).is_none(),
            "honk changes no state"
        );
        remember(&state, car, VIN, CommandName::ChargeStop, None).await;
        assert!(state.inner.archive.rereads.next(VIN).is_some());
    }
}

/// The pull-to-refresh wake, over a scripted car.
#[cfg(test)]
mod wake_tests {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tesla_vehicle_command::{
        CommandError, CommandTransport, PrivateKey, Vehicle, WakeStatus as CarWake,
    };

    use super::{WakeStatus, awake_without_asking, wake_status};

    /// Answers each wake with the next scripted result, and counts them.
    struct Script {
        answers: Mutex<Vec<Result<bool, CommandError>>>,
        calls: AtomicUsize,
    }

    impl CommandTransport for Script {
        fn vin(&self) -> &'static str {
            "TESTVIN0000000001"
        }

        fn exchange(
            &self,
            _message: &[u8],
        ) -> impl Future<Output = Result<Vec<u8>, CommandError>> + Send {
            std::future::ready(Err(CommandError::Busy))
        }

        fn wake(&self) -> impl Future<Output = Result<CarWake, CommandError>> + Send {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let answer = self.answers.lock().unwrap().remove(0);
            std::future::ready(answer.map(|online| CarWake {
                state: Some(if online { "online" } else { "asleep" }.to_owned()),
                online,
            }))
        }
    }

    fn car(answers: Vec<Result<bool, CommandError>>) -> Vehicle<Script> {
        let script = Script {
            answers: Mutex::new(answers),
            calls: AtomicUsize::new(0),
        };
        Vehicle::new(script, PrivateKey::generate().unwrap()).unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn a_car_that_comes_online_is_reported_online_without_more_wakes() {
        let car = car(vec![Ok(false), Ok(false), Ok(true)]);
        let started = tokio::time::Instant::now();
        assert_eq!(wake_status(&car).await, WakeStatus::Online);
        assert_eq!(started.elapsed().as_secs(), 10, "two waits of 5 s");
    }

    #[tokio::test(start_paused = true)]
    async fn a_car_that_stays_asleep_times_out_inside_45_seconds() {
        let car = car((0..8).map(|_| Ok(false)).collect());
        let started = tokio::time::Instant::now();
        assert_eq!(wake_status(&car).await, WakeStatus::AsleepTimeout);
        let waited = started.elapsed().as_secs();
        assert!((30..=45).contains(&waited), "{waited} s");
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_wake_is_an_error() {
        let car = car(vec![Err(CommandError::KeyNotPaired)]);
        assert_eq!(wake_status(&car).await, WakeStatus::Error);
    }

    #[test]
    fn only_a_car_known_to_be_awake_skips_the_wake_up() {
        for awake in ["driving", "charging", "updating"] {
            assert!(awake_without_asking(Some(awake)), "{awake}");
        }
        for ask in [Some("asleep"), Some("offline"), Some("online"), None] {
            assert!(!awake_without_asking(ask), "{ask:?}");
        }
    }
}
