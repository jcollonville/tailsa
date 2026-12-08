// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! JSON versions of the Settings, System and Tesla connection
//! screens, for Tailsa.
//!
//! Every route needs a signed-in browser session (API tokens get 403), and
//! the rules are the console's: reading is open to any signed-in user,
//! every change needs an admin, and the database backup also needs the admin's
//! password in the request. `require_bearer` has already checked CSRF and origin
//! for non-GET.
//! The actions call the same functions as the console forms in `ui.rs`.

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use super::ui::{self, SystemFacts, VehicleDeletion};
use super::{ApiError, SessionGrant, api_session, vehicle_visible};
use crate::app::AppState;
use crate::error::AppError;
use crate::settings::{REGISTRY, ValueKind};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/settings", get(settings))
        .route("/api/v1/settings/{key}", put(save_setting))
        .route("/api/v1/system", get(system))
        .route("/api/v1/system/backup", post(backup))
        .route("/api/v1/system/fleet/resume", post(resume_fleet))
        .route("/api/v1/accounts", post(add_account))
        .route("/api/v1/accounts/{id}/disconnect", post(disconnect_account))
        .route("/api/v1/connection", get(connection))
        .route("/api/v1/connection/partner", post(register_partner))
        .route("/api/v1/connection/telemetry", post(resend_telemetry))
        .route("/api/v1/connection/refresh", post(refresh_fleet))
        .route("/api/v1/connection/disconnect", post(disconnect_fleet))
        .route("/api/v1/vehicles/{id}/delete", post(delete_vehicle))
        .route("/api/v1/debug", get(debug))
}

/// Diagnostics for an admin: subsystem status, recent Fleet calls, recent log lines.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct DebugJson {
    pub board: crate::debug::DebugSnapshot,
    pub logs: Vec<crate::logs::LogLine>,
}

#[utoipa::path(get, path = "/api/v1/debug", tag = "admin",
    responses((status = 200, body = DebugJson), (status = 403, body = super::ErrorBody)))]
pub(crate) async fn debug(State(app): State<AppState>) -> Result<Json<DebugJson>, ApiError> {
    admin()?;
    Ok(Json(DebugJson {
        board: app.inner.debug.snapshot(),
        logs: app.inner.logs.lines(),
    }))
}

fn session() -> Result<SessionGrant, ApiError> {
    api_session().ok_or(ApiError::Forbidden)
}

fn admin() -> Result<SessionGrant, ApiError> {
    session().and_then(|grant| {
        if grant.admin {
            Ok(grant)
        } else {
            Err(ApiError::Forbidden)
        }
    })
}

fn rejected(message: &str) -> ApiError {
    ApiError::Rejected(message.to_owned())
}

async fn page(app: &AppState, headers: &HeaderMap) -> Result<ui::Page, ApiError> {
    ui::signed_page(app, headers)
        .await
        .ok_or(ApiError::Forbidden)
}

/// One row of the effective settings table.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct SettingJson {
    /// Environment variable, or `DATA_SOURCE` (`polling` or `telemetry`).
    pub key: &'static str,
    /// Value in force; absent when unset.
    pub value: Option<String>,
    /// `env`, `default`, `setting`, or `setting_env_hidden` (a stored value
    /// hides an explicit environment value).
    pub source: &'static str,
    /// Can be changed with `PUT /api/v1/settings/{key}` (admins).
    pub editable: bool,
}

/// A setting an admin may change without a restart.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct EditableSettingJson {
    pub key: &'static str,
    /// `polling`, `fleet`, `nominatim`, `mqtt` or `misc`.
    pub group: &'static str,
    /// `bool`, `integer`, `number` or `text`.
    pub kind: &'static str,
    pub min: Option<u64>,
    pub max: Option<u64>,
    /// Deprecated: always false. Sudo mode is gone.
    #[schema(deprecated)]
    pub sudo: bool,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct SettingsJson {
    pub rows: Vec<SettingJson>,
    /// Empty unless the session is an admin.
    pub editable: Vec<EditableSettingJson>,
}

#[utoipa::path(get, path = "/api/v1/settings", tag = "admin",
    responses((status = 200, body = SettingsJson), (status = 403, body = super::ErrorBody)))]
pub(crate) async fn settings(State(app): State<AppState>) -> Result<Json<SettingsJson>, ApiError> {
    let grant = session()?;
    let rows = ui::settings_rows(&app, grant.admin)
        .into_iter()
        .map(|row| SettingJson {
            key: row.key,
            value: row.value,
            source: row.source,
            editable: row.editable,
        })
        .collect();
    let editable = if grant.admin {
        REGISTRY
            .iter()
            .map(|spec| {
                let (kind, min, max) = match spec.kind {
                    ValueKind::Bool => ("bool", None, None),
                    ValueKind::U64 { min, max } => ("integer", Some(min), Some(max)),
                    ValueKind::F64 => ("number", None, None),
                    ValueKind::Text => ("text", None, None),
                };
                EditableSettingJson {
                    key: spec.key,
                    group: spec.group.code(),
                    kind,
                    min,
                    max,
                    sudo: false,
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    Ok(Json(SettingsJson { rows, editable }))
}

/// New value for one setting. Blank goes back to the environment.
#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct SettingValueJson {
    #[serde(default)]
    pub value: String,
    /// Limit the change to one vehicle; absent for all vehicles.
    #[serde(default)]
    pub vehicle_id: Option<i64>,
}

#[utoipa::path(put, path = "/api/v1/settings/{key}", tag = "admin",
    params(("key" = String, Path)), request_body = SettingValueJson,
    responses((status = 204), (status = 403, body = super::ErrorBody),
        (status = 404, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn save_setting(
    State(app): State<AppState>,
    Path(key): Path<String>,
    Json(body): Json<SettingValueJson>,
) -> Result<StatusCode, ApiError> {
    let grant = admin()?;
    if !REGISTRY.iter().any(|spec| spec.key == key) {
        return Err(ApiError::NotFound);
    }
    // A destination for vehicle data is audited with its value.
    let outbound = crate::settings::is_outbound(&key);
    if body.value.chars().count() > 2000 || body.value.chars().any(char::is_control) {
        return Err(ApiError::BadRequest("value too long or invalid"));
    }
    if let Some(vehicle) = body.vehicle_id
        && (vehicle <= 0 || !vehicle_visible(vehicle))
    {
        return Err(ApiError::NotFound);
    }
    crate::settings::set_and_publish(
        &app.inner.db,
        Some(&app.inner.runtime),
        body.vehicle_id,
        &key,
        &body.value,
    )
    .await
    .map_err(|err| match err {
        AppError::Message(text) => ApiError::Rejected(text),
        other => {
            tracing::warn!(error = %crate::error::redact_secrets(&other.to_string()), "setting was not saved");
            ApiError::Internal
        }
    })?;
    crate::identity::audit(
        &app.inner.db,
        Some(grant.user_id),
        "settings.change",
        "ok",
        &if outbound {
            serde_json::json!({ "key": key, "value": body.value, "vehicle_id": body.vehicle_id })
        } else {
            serde_json::json!({ "key": key })
        }
        .to_string(),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// The System screen, with what this session may do.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct SystemJson {
    #[serde(flatten)]
    pub facts: SystemFacts,
    pub admin: bool,
    /// Deprecated: always false. Sudo mode is gone.
    #[schema(deprecated)]
    pub sudo: bool,
}

#[utoipa::path(get, path = "/api/v1/system", tag = "admin",
    responses((status = 200, body = SystemJson), (status = 403, body = super::ErrorBody)))]
pub(crate) async fn system(State(app): State<AppState>) -> Result<Json<SystemJson>, ApiError> {
    let grant = session()?;
    Ok(Json(SystemJson {
        facts: ui::system_facts(&app).await,
        admin: grant.admin,
        sudo: false,
    }))
}

/// SQL dump of the whole database (`pg_dump`). It holds every stored secret, so the
/// admin types the password again.
#[utoipa::path(post, path = "/api/v1/system/backup", tag = "admin", request_body = super::account::PasswordConfirmJson,
    responses((status = 200, content_type = "application/sql", description = "The dump, as an attachment"),
        (status = 403, body = super::ErrorBody),
        (status = 422, body = super::ErrorBody, description = "Password missing or wrong"),
        (status = 429, body = super::ErrorBody, description = "Too many wrong passwords; retry later"),
        (status = 502, description = "pg_dump failed")))]
pub(crate) async fn backup(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<super::account::PasswordConfirmJson>,
) -> Result<Response, ApiError> {
    let grant = admin()?;
    super::confirm_password(
        &app,
        &headers,
        grant.user_id,
        body.current_password.as_deref(),
        "backup",
    )
    .await?;
    Ok(ui::database_dump(&app).await)
}

#[utoipa::path(post, path = "/api/v1/system/fleet/resume", tag = "admin",
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn resume_fleet(State(app): State<AppState>) -> Result<StatusCode, ApiError> {
    admin()?;
    ui::resume_core(&app).await.map_err(rejected)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct AccountJson {
    pub label: String,
}

#[utoipa::path(post, path = "/api/v1/accounts", tag = "admin", request_body = AccountJson,
    responses((status = 201), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn add_account(
    State(app): State<AppState>,
    Json(body): Json<AccountJson>,
) -> Result<StatusCode, ApiError> {
    admin()?;
    if body.label.chars().any(char::is_control) {
        return Err(ApiError::BadRequest("label invalid"));
    }
    ui::add_account_core(&app, &body.label)
        .await
        .map_err(rejected)?;
    Ok(StatusCode::CREATED)
}

#[utoipa::path(post, path = "/api/v1/accounts/{id}/disconnect", tag = "admin",
    params(("id" = i64, Path)),
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 404, body = super::ErrorBody)))]
pub(crate) async fn disconnect_account(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    admin()?;
    if ui::disconnect_account_core(&app, id)
        .await
        .map_err(rejected)?
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::NotFound)
    }
}

/// One step of the Tesla connection guide. Codes only, see
/// `crate::connection::build` for the detail codes of each step.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct GuideStepJson {
    pub index: u8,
    /// `domain`, `app`, `partner`, `account`, `key` or `telemetry`.
    pub id: &'static str,
    pub optional: bool,
    /// `done`, `todo`, `error` or `blocked`.
    pub state: &'static str,
    /// What the state rests on, per step.
    pub detail: &'static str,
    /// Step to finish first, when `blocked`.
    pub needs: Option<u8>,
    /// Public key fingerprint, once the `domain` step is done.
    pub fingerprint: Option<String>,
    /// Scopes the Fleet token lacks.
    pub missing_scopes: Vec<String>,
    /// The Fleet token expires within the hour.
    pub expiring: bool,
    /// The last token refresh failed.
    pub refresh_failed: bool,
    /// `register_partner`, `connect`, `pair` or `resend_telemetry`.
    pub action: Option<&'static str>,
    /// Link to open on the phone for `pair`.
    pub pair_url: Option<String>,
    /// QR code of `pair_url` as an SVG data URL, for an `<img>`.
    pub pair_qr: Option<String>,
    /// Values to copy when the step is done by hand.
    pub manual: Option<ManualJson>,
    pub show_refresh: bool,
    pub cars: Vec<CarLineJson>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ManualJson {
    pub copies: Vec<CopyJson>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct CopyJson {
    /// `domain`, `public_key`, `redirect_uri`, `link`, `port` or `variable`.
    pub label: &'static str,
    pub value: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct CarLineJson {
    pub name: String,
    /// `paired`, `unpaired` or `unknown`.
    pub key: Option<&'static str>,
    /// `skipped`, `sent`, `not_sent` or `not_requested`.
    pub config: Option<&'static str>,
    /// Tesla's skip reason code.
    pub skip_reason: Option<String>,
    /// Seconds since the last telemetry message.
    pub message_age_s: Option<u64>,
    /// The last message is too old to replace polling.
    pub message_stale: bool,
    /// Telemetry health code.
    pub health: Option<&'static str>,
    /// `ok`, `warn` or `bad`.
    pub health_tone: &'static str,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct DeletableVehicleJson {
    pub id: i64,
    /// Name to type back to confirm the deletion.
    pub name: String,
}

/// The Tesla connection screen.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ConnectionJson {
    pub admin: bool,
    /// Deprecated: always false. Sudo mode is gone.
    #[schema(deprecated)]
    pub sudo: bool,
    /// Required steps done, out of `required`.
    pub validated: u8,
    pub required: u8,
    pub steps: Vec<GuideStepJson>,
    /// Other vehicles that share the Tesla account.
    pub shared_names: Vec<String>,
    pub shared_ok: bool,
    pub show_disconnect: bool,
    pub revoke_url: Option<String>,
    pub deletions: Vec<DeletableVehicleJson>,
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct ConnectionQuery {
    #[serde(default)]
    pub vehicle_id: Option<i64>,
}

#[utoipa::path(get, path = "/api/v1/connection", tag = "admin", params(ConnectionQuery),
    responses((status = 200, body = ConnectionJson), (status = 403, body = super::ErrorBody),
        (status = 404, body = super::ErrorBody)))]
pub(crate) async fn connection(
    State(app): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ConnectionQuery>,
) -> Result<Json<ConnectionJson>, ApiError> {
    session()?;
    let page = page(&app, &headers).await?;
    if let Some(id) = query.vehicle_id
        && !page.vehicles.iter().any(|vehicle| vehicle.id == id)
    {
        return Err(ApiError::NotFound);
    }
    let model = ui::connection_model(&app, &page, query.vehicle_id).await;
    let report = model.report;
    Ok(Json(ConnectionJson {
        admin: page.admin,
        sudo: false,
        validated: report.validated,
        required: report.required,
        steps: report.steps.into_iter().map(step_json).collect(),
        shared_names: model.shared_names,
        shared_ok: model.shared_ok,
        show_disconnect: report.show_disconnect,
        revoke_url: report.revoke_url,
        deletions: report
            .deletions
            .into_iter()
            .map(|vehicle| DeletableVehicleJson {
                id: vehicle.id,
                name: vehicle.name,
            })
            .collect(),
    }))
}

fn step_json(step: crate::connection::GuideStep) -> GuideStepJson {
    use crate::connection::GuideAction;
    let (action, pair_url, pair_qr) = match step.action {
        None => (None, None, None),
        Some(GuideAction::RegisterPartner) => (Some("register_partner"), None, None),
        Some(GuideAction::Connect) => (Some("connect"), None, None),
        Some(GuideAction::ResendTelemetry) => (Some("resend_telemetry"), None, None),
        Some(GuideAction::Pair { url, qr }) => (Some("pair"), Some(url), svg_data_url(&qr)),
    };
    GuideStepJson {
        index: step.index,
        id: step.id,
        optional: step.optional,
        state: step.state,
        detail: step.detail,
        needs: step.needs,
        fingerprint: step.fingerprint,
        missing_scopes: step.missing_scopes,
        expiring: step.expiring,
        refresh_failed: step.refresh_failed,
        action,
        pair_url,
        pair_qr,
        manual: step.manual.map(|manual| ManualJson {
            copies: manual
                .copies
                .into_iter()
                .map(|copy| CopyJson {
                    label: copy.label,
                    value: copy.value,
                })
                .collect(),
        }),
        show_refresh: step.show_refresh,
        cars: step
            .cars
            .into_iter()
            .map(|car| CarLineJson {
                name: car.name,
                key: car.key,
                config: car.config,
                skip_reason: car.skip_reason,
                message_age_s: car.message_age_s,
                message_stale: car.message_stale,
                health: car.health,
                health_tone: car.health_tone,
            })
            .collect(),
    }
}

/// An `<img>` never runs script inside an SVG, so the QR code can travel as data.
fn svg_data_url(svg: &str) -> Option<String> {
    use base64::Engine as _;
    if svg.is_empty() {
        return None;
    }
    Some(format!(
        "data:image/svg+xml;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(svg)
    ))
}

#[utoipa::path(post, path = "/api/v1/connection/partner", tag = "admin",
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn register_partner(State(app): State<AppState>) -> Result<StatusCode, ApiError> {
    admin()?;
    ui::partner_core(&app, true).await.map_err(rejected)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/connection/telemetry", tag = "admin",
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn resend_telemetry(State(app): State<AppState>) -> Result<StatusCode, ApiError> {
    admin()?;
    ui::telemetry_core(&app).await.map_err(rejected)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/connection/refresh", tag = "admin",
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn refresh_fleet(State(app): State<AppState>) -> Result<StatusCode, ApiError> {
    admin()?;
    ui::refresh_core(&app).await.map_err(rejected)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Typed confirmation for a destructive action.
#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct ConfirmJson {
    /// `disconnect` for the Fleet tokens, the vehicle name for a deletion.
    #[serde(default)]
    pub confirm: String,
}

#[utoipa::path(post, path = "/api/v1/connection/disconnect", tag = "admin", request_body = ConfirmJson,
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn disconnect_fleet(
    State(app): State<AppState>,
    Json(body): Json<ConfirmJson>,
) -> Result<StatusCode, ApiError> {
    admin()?;
    ui::disconnect_core(&app, &body.confirm)
        .await
        .map_err(rejected)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/delete", tag = "admin",
    params(("id" = i64, Path)), request_body = ConfirmJson,
    responses((status = 204), (status = 403, body = super::ErrorBody),
        (status = 404, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn delete_vehicle(
    State(app): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<ConfirmJson>,
) -> Result<Response, ApiError> {
    admin()?;
    if id <= 0 || !vehicle_visible(id) {
        return Err(ApiError::NotFound);
    }
    match ui::delete_vehicle_core(&app, id, &body.confirm)
        .await
        .map_err(rejected)?
    {
        VehicleDeletion::Deleted => Ok(StatusCode::NO_CONTENT.into_response()),
        VehicleDeletion::Missing => Err(ApiError::NotFound),
    }
}
