// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! JSON writes for Tailsa: the same edits as the console forms (`edits.rs`),
//! on the same domain functions, with the same rules.
//!
//! Every route here needs a signed-in browser session: `require_bearer` has
//! already checked the `X-CSRF-Token` echo and the same-origin rule for these
//! non-GET requests. API tokens stay read-only. The vehicle must be one the
//! session can see, exactly as the console `gate`. Purge also needs an admin
//! with a fresh sudo and the drive id typed back.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::{ApiError, SessionGrant, api_session, vehicle_visible};
use crate::app::AppState;
use crate::edits::{self, ChargeEdit, DriveEdit, PurgePositions};
use crate::error::AppError;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/vehicles/{id}/drives/{drive}", patch(edit_drive))
        .route(
            "/api/v1/vehicles/{id}/drives/{drive}/recompute",
            post(recompute_drive),
        )
        .route(
            "/api/v1/vehicles/{id}/drives/{drive}/split",
            post(split_drive),
        )
        .route(
            "/api/v1/vehicles/{id}/drives/{drive}/merge",
            post(merge_drives),
        )
        .route(
            "/api/v1/vehicles/{id}/drives/{drive}/trash",
            post(trash_drive),
        )
        .route(
            "/api/v1/vehicles/{id}/drives/{drive}/restore",
            post(restore_drive),
        )
        .route(
            "/api/v1/vehicles/{id}/drives/{drive}/purge",
            post(purge_drive),
        )
        .route("/api/v1/vehicles/{id}/charges", post(manual_charge))
        .route("/api/v1/vehicles/{id}/charges/{charge}", patch(edit_charge))
        .route(
            "/api/v1/vehicles/{id}/charges/{charge}/trash",
            post(trash_charge),
        )
        .route("/api/v1/vehicles/{id}/recompute", post(recompute_all))
}

/// Notes and places of a drive. Absent or blank text clears it; an id of 0 clears a place.
#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct DriveEditJson {
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub start_address_id: Option<i64>,
    #[serde(default)]
    pub end_address_id: Option<i64>,
    #[serde(default)]
    pub start_geofence_id: Option<i64>,
    #[serde(default)]
    pub end_geofence_id: Option<i64>,
}

/// Editable fields of a charge.
#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct ChargeEditJson {
    /// Cost in the configured currency, `>= 0`.
    #[serde(default)]
    pub cost: Option<f64>,
    #[serde(default)]
    pub is_dc: Option<bool>,
    #[serde(default)]
    pub charger_type: Option<String>,
    #[serde(default)]
    pub geofence_id: Option<i64>,
    #[serde(default)]
    pub note: Option<String>,
}

/// A charge typed by hand (no measurements).
#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct ManualChargeJson {
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    #[serde(default)]
    pub cost: Option<f64>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct SplitJson {
    /// Cut instant, strictly inside the drive.
    pub at: DateTime<Utc>,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct MergeJson {
    /// The other drive: the one right before or right after.
    pub other: i64,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct PurgeJson {
    /// The drive id typed back by the user.
    pub confirm_id: i64,
    /// `detach` keeps the positions without a drive; `delete` removes them.
    pub positions: PurgeMode,
}

#[derive(Deserialize, Clone, Copy, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PurgeMode {
    Detach,
    Delete,
}

/// Id of a row a write created.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct CreatedJson {
    pub id: i64,
}

/// Count of drives a bulk recompute touched.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct RecomputedJson {
    pub drives: u64,
}

const MAX_TEXT: usize = 2_000;

/// The session behind a write, after the vehicle visibility check.
fn writer(vehicle: i64) -> Result<SessionGrant, ApiError> {
    let session = api_session().ok_or(ApiError::Forbidden)?;
    if !vehicle_visible(vehicle) {
        return Err(ApiError::NotFound);
    }
    Ok(session)
}

fn text(value: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let value = value.trim();
    if value.chars().count() > MAX_TEXT || value.chars().any(|ch| ch.is_control() && ch != '\n') {
        return Err(ApiError::BadRequest("text too long or invalid"));
    }
    Ok((!value.is_empty()).then(|| value.to_owned()))
}

fn place_id(value: Option<i64>) -> Result<Option<i64>, ApiError> {
    match value {
        None | Some(0) => Ok(None),
        Some(id) if id > 0 => Ok(Some(id)),
        Some(_) => Err(ApiError::BadRequest("invalid id")),
    }
}

fn cost(value: Option<f64>) -> Result<Option<f64>, ApiError> {
    match value {
        Some(cost) if !cost.is_finite() || !(0.0..=100_000.0).contains(&cost) => {
            Err(ApiError::BadRequest("invalid cost"))
        }
        other => Ok(other),
    }
}

/// Domain refusals become 422 with their validation text; anything else is internal.
fn outcome<T>(result: Result<T, AppError>) -> Result<T, ApiError> {
    result.map_err(|err| match err {
        AppError::Message(text) => ApiError::Rejected(text),
        other => {
            tracing::warn!(error = %crate::error::redact_secrets(&other.to_string()), "api write failed");
            ApiError::Internal
        }
    })
}

#[utoipa::path(patch, path = "/api/v1/vehicles/{id}/drives/{drive}", tag = "write",
    params(("id" = i64, Path), ("drive" = i64, Path)), request_body = DriveEditJson,
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn edit_drive(
    State(app): State<AppState>,
    Path((vehicle, drive)): Path<(i64, i64)>,
    Json(body): Json<DriveEditJson>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    let edit = DriveEdit {
        note: text(body.note)?,
        tag: text(body.tag)?,
        start_address_id: place_id(body.start_address_id)?,
        end_address_id: place_id(body.end_address_id)?,
        start_geofence_id: place_id(body.start_geofence_id)?,
        end_geofence_id: place_id(body.end_geofence_id)?,
    };
    outcome(edits::edit_drive(&app.inner.db, session.user_id, vehicle, drive, &edit).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/drives/{drive}/recompute", tag = "write",
    params(("id" = i64, Path), ("drive" = i64, Path)),
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn recompute_drive(
    State(app): State<AppState>,
    Path((vehicle, drive)): Path<(i64, i64)>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    outcome(edits::recompute_drive(&app.inner.db, session.user_id, vehicle, drive).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/drives/{drive}/split", tag = "write",
    params(("id" = i64, Path), ("drive" = i64, Path)), request_body = SplitJson,
    responses((status = 201, body = CreatedJson), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn split_drive(
    State(app): State<AppState>,
    Path((vehicle, drive)): Path<(i64, i64)>,
    Json(body): Json<SplitJson>,
) -> Result<Response, ApiError> {
    let session = writer(vehicle)?;
    let id =
        outcome(edits::split_drive(&app.inner.db, session.user_id, vehicle, drive, body.at).await)?;
    Ok((StatusCode::CREATED, Json(CreatedJson { id })).into_response())
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/drives/{drive}/merge", tag = "write",
    params(("id" = i64, Path), ("drive" = i64, Path)), request_body = MergeJson,
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn merge_drives(
    State(app): State<AppState>,
    Path((vehicle, drive)): Path<(i64, i64)>,
    Json(body): Json<MergeJson>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    outcome(edits::merge_drives(&app.inner.db, session.user_id, vehicle, drive, body.other).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/drives/{drive}/trash", tag = "write",
    params(("id" = i64, Path), ("drive" = i64, Path)),
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn trash_drive(
    State(app): State<AppState>,
    Path((vehicle, drive)): Path<(i64, i64)>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    outcome(edits::trash_drive(&app.inner.db, session.user_id, vehicle, drive).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/drives/{drive}/restore", tag = "write",
    params(("id" = i64, Path), ("drive" = i64, Path)),
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn restore_drive(
    State(app): State<AppState>,
    Path((vehicle, drive)): Path<(i64, i64)>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    outcome(edits::restore_drive(&app.inner.db, session.user_id, vehicle, drive).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/drives/{drive}/purge", tag = "write",
    params(("id" = i64, Path), ("drive" = i64, Path)), request_body = PurgeJson,
    responses((status = 204), (status = 403, body = super::ErrorBody), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn purge_drive(
    State(app): State<AppState>,
    Path((vehicle, drive)): Path<(i64, i64)>,
    Json(body): Json<PurgeJson>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    if !session.admin || !session.sudo {
        return Err(ApiError::Forbidden);
    }
    if body.confirm_id != drive {
        return Err(ApiError::BadRequest("confirmation does not match"));
    }
    let mode = match body.positions {
        PurgeMode::Detach => PurgePositions::Detach,
        PurgeMode::Delete => PurgePositions::DeleteRange,
    };
    outcome(edits::purge_drive(&app.inner.db, session.user_id, vehicle, drive, mode).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(patch, path = "/api/v1/vehicles/{id}/charges/{charge}", tag = "write",
    params(("id" = i64, Path), ("charge" = i64, Path)), request_body = ChargeEditJson,
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn edit_charge(
    State(app): State<AppState>,
    Path((vehicle, charge)): Path<(i64, i64)>,
    Json(body): Json<ChargeEditJson>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    let edit = ChargeEdit {
        cost: cost(body.cost)?,
        is_dc: body.is_dc,
        charger_type: text(body.charger_type)?,
        geofence_id: place_id(body.geofence_id)?,
        note: text(body.note)?,
    };
    outcome(edits::edit_charge(&app.inner.db, session.user_id, vehicle, charge, &edit).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/charges/{charge}/trash", tag = "write",
    params(("id" = i64, Path), ("charge" = i64, Path)),
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn trash_charge(
    State(app): State<AppState>,
    Path((vehicle, charge)): Path<(i64, i64)>,
) -> Result<StatusCode, ApiError> {
    let session = writer(vehicle)?;
    outcome(edits::trash_charge(&app.inner.db, session.user_id, vehicle, charge).await)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/charges", tag = "write",
    params(("id" = i64, Path)), request_body = ManualChargeJson,
    responses((status = 201, body = CreatedJson), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn manual_charge(
    State(app): State<AppState>,
    Path(vehicle): Path<i64>,
    Json(body): Json<ManualChargeJson>,
) -> Result<Response, ApiError> {
    let session = writer(vehicle)?;
    let edit = ChargeEdit {
        cost: cost(body.cost)?,
        is_dc: None,
        charger_type: None,
        geofence_id: None,
        note: text(body.note)?,
    };
    let id = outcome(
        edits::create_manual_charge(
            &app.inner.db,
            session.user_id,
            vehicle,
            body.start,
            body.end,
            &edit,
        )
        .await,
    )?;
    Ok((StatusCode::CREATED, Json(CreatedJson { id })).into_response())
}

#[utoipa::path(post, path = "/api/v1/vehicles/{id}/recompute", tag = "write",
    params(("id" = i64, Path)),
    responses((status = 200, body = RecomputedJson), (status = 403, body = super::ErrorBody)))]
pub(crate) async fn recompute_all(
    State(app): State<AppState>,
    Path(vehicle): Path<i64>,
) -> Result<Json<RecomputedJson>, ApiError> {
    let session = writer(vehicle)?;
    let drives = outcome(edits::recompute_vehicle(&app.inner.db, session.user_id, vehicle).await)?;
    Ok(Json(RecomputedJson { drives }))
}
