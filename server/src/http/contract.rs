// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! JSON contract for Tailsa, the Lit web app served under `/app`.
//!
//! The OpenAPI document is generated from the handler annotations with
//! `utoipa` and committed as `server/openapi.json`; a unit test fails when the
//! committed file is stale. Tailsa generates its TypeScript client from it.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use utoipa::ToSchema;

use super::markup::{Recent, Status, StatusNotice};
use super::{ApiError, ErrorBody};
use crate::app::AppState;

/// Major version of the JSON API. Bumped on breaking changes only.
pub(crate) const API_VERSION: u32 = 1;

/// Git revision baked in at build time (`TESLA_LOGGER_REVISION`), `unknown` otherwise.
pub(crate) const SERVER_REVISION: &str = match option_env!("TESLA_LOGGER_REVISION") {
    Some(revision) => revision,
    None => "unknown",
};

#[derive(Serialize, ToSchema)]
pub(crate) struct InfoJson {
    /// Major API version; Tailsa refuses to run against another one.
    pub api_version: u32,
    pub server_version: &'static str,
    pub server_revision: &'static str,
    /// Build of the Tailsa web app embedded in this server, if any.
    pub web: Option<WebBuildJson>,
}

#[derive(Serialize, ToSchema, Clone, Debug, PartialEq, Eq)]
pub(crate) struct WebBuildJson {
    pub version: String,
    pub revision: String,
    /// API major version the web build was compiled against.
    pub api: u32,
}

#[utoipa::path(
    get,
    path = "/api/v1/info",
    tag = "meta",
    responses(
        (status = 200, body = InfoJson),
        (status = 401, description = "Missing or invalid credential", body = ErrorBody)
    )
)]
pub(crate) async fn info(State(app): State<AppState>) -> Json<InfoJson> {
    Json(InfoJson {
        api_version: API_VERSION,
        server_version: env!("CARGO_PKG_VERSION"),
        server_revision: SERVER_REVISION,
        web: app.inner.web.build(),
    })
}

#[derive(Serialize, ToSchema)]
pub(crate) struct MeJson {
    pub username: String,
    pub admin: bool,
    /// Elevated ("sudo") mode is active for sensitive settings.
    pub sudo: bool,
    /// Vehicle this session opened last, if still accessible.
    pub last_vehicle: Option<i64>,
    /// Anti-CSRF token to send as `X-CSRF-Token` on state-changing requests.
    pub csrf: String,
}

/// The signed-in browser user. API tokens have no user session and get 401.
#[utoipa::path(
    get,
    path = "/api/v1/me",
    tag = "meta",
    security(("session" = [])),
    responses(
        (status = 200, body = MeJson),
        (status = 401, description = "No signed-in session", body = ErrorBody)
    )
)]
pub(crate) async fn me(State(app): State<AppState>, headers: HeaderMap) -> Response {
    let Some(principal) = super::ui_session(&app, &headers).await else {
        return ApiError::Unauthorized.into_response();
    };
    if principal.needs_setup() {
        return ApiError::Unauthorized.into_response();
    }
    let Ok(csrf) = super::ui::ensure_csrf(&app, &headers) else {
        return ApiError::Internal.into_response();
    };
    let body = MeJson {
        admin: principal.is_admin(),
        sudo: principal.sudo_active(),
        last_vehicle: principal.last_vehicle,
        username: principal.username,
        csrf: csrf.0,
    };
    let mut response = Json(body).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Some(cookie) = csrf.1 {
        headers.insert(header::SET_COOKIE, cookie);
    }
    response
}

#[derive(Serialize, ToSchema, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub(crate) enum StatusKey {
    Driving,
    Charging,
    Plugged,
    Parked,
    Asleep,
    Offline,
    Updating,
    Unknown,
}

impl From<Status> for StatusKey {
    fn from(status: Status) -> Self {
        match status {
            Status::Driving => Self::Driving,
            Status::Charging => Self::Charging,
            Status::Plugged => Self::Plugged,
            Status::Parked => Self::Parked,
            Status::Asleep => Self::Asleep,
            Status::Offline => Self::Offline,
            Status::Updating => Self::Updating,
            Status::Unknown => Self::Unknown,
        }
    }
}

/// A labelled value, already formatted in French as on the server console.
#[derive(Serialize, ToSchema)]
pub(crate) struct FactJson {
    pub label: String,
    pub value: String,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct PlaceJson {
    pub name: String,
    pub detail: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct RecentJson {
    pub id: i64,
    /// Local day and time, e.g. « Aujourd'hui · 10:27 ».
    pub when: String,
    pub from: Option<String>,
    pub to: String,
    pub primary: String,
    pub secondary: String,
    /// Still in progress.
    pub open: bool,
}

impl From<Recent> for RecentJson {
    fn from(recent: Recent) -> Self {
        Self {
            id: recent.id,
            when: recent.when,
            from: recent.from,
            to: recent.to,
            primary: recent.primary,
            secondary: recent.secondary,
            open: recent.open,
        }
    }
}

#[derive(Serialize, ToSchema)]
pub(crate) struct NoticeJson {
    /// `true` for a problem (role `alert`), `false` for information.
    pub alert: bool,
    pub icon: String,
    pub text: String,
}

impl From<StatusNotice> for NoticeJson {
    fn from(notice: StatusNotice) -> Self {
        Self {
            alert: notice.role == "alert",
            icon: notice.icon.to_owned(),
            text: notice.text,
        }
    }
}

/// Everything the overview and fleet cards show for one vehicle.
#[derive(Serialize, ToSchema)]
pub(crate) struct SummaryJson {
    pub id: i64,
    pub name: String,
    pub model: Option<String>,
    pub trim: Option<String>,
    pub status: StatusKey,
    pub status_label: String,
    pub battery_pct: Option<f64>,
    pub limit_pct: Option<f64>,
    /// Formatted range, e.g. « 349 km ».
    pub range: String,
    /// One line under the battery, such as the charging power and time to full.
    pub note: Option<String>,
    pub schedule: Option<String>,
    pub facts: Vec<FactJson>,
    pub place: Option<PlaceJson>,
    /// « il y a 3 min ».
    pub updated: String,
    pub updated_at: Option<String>,
    /// Same-origin official render, absent when there is none.
    pub image_url: Option<String>,
    /// Projected mini-map; no coordinates leave the server.
    pub mini_map: super::viz::MiniMapModel,
    pub last_drive: Option<RecentJson>,
    pub last_charge: Option<RecentJson>,
    /// This month's totals for the vehicle.
    pub month: Vec<FactJson>,
    pub telemetry_notice: Option<NoticeJson>,
    pub last_error: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/vehicles/{id}/summary",
    tag = "read",
    params(("id" = i64, Path, description = "Vehicle id")),
    responses(
        (status = 200, body = SummaryJson),
        (status = 401, description = "Missing or invalid credential", body = ErrorBody),
        (status = 404, description = "Unknown or inaccessible vehicle", body = ErrorBody)
    )
)]
pub(crate) async fn summary(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<SummaryJson>, ApiError> {
    if !super::vehicle_visible(id) {
        return Err(ApiError::NotFound);
    }
    let row: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT COALESCE(NULLIF(v.name, ''), 'Véhicule ' || v.id::text), s.last_error
         FROM vehicles v LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
         WHERE v.id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .map_err(|err| {
        tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "summary lookup failed");
        ApiError::Internal
    })?;
    let Some((name, last_error)) = row else {
        return Err(ApiError::NotFound);
    };
    let tz = super::format::zone(&app, Some(id)).await;
    let (last_drive, last_charge, car, month, notice) = tokio::join!(
        super::overview::recent_drive(&app, id, tz),
        super::overview::recent_charge(&app, id, tz),
        super::overview::car_card(&app, id),
        super::overview::month(&app, id, tz),
        super::overview::telemetry_notice(&app, id),
    );
    let image_url = car
        .look
        .render
        .as_ref()
        .map(|spec| format!("/api/v1/vehicles/{id}/car.png?v={}", spec.version()));
    Ok(Json(SummaryJson {
        id,
        name: name.unwrap_or_default(),
        model: car.look.model.map(str::to_owned),
        trim: car.trim,
        status: car.status.into(),
        status_label: car.status.label().to_owned(),
        battery_pct: car.battery_pct,
        limit_pct: car.limit_pct,
        range: car.range,
        note: car.note,
        schedule: car.schedule,
        facts: facts(car.facts),
        place: car.place.map(|place| PlaceJson {
            name: place.name,
            detail: place.detail,
        }),
        updated: car.updated,
        updated_at: car.updated_iso,
        image_url,
        mini_map: car.map,
        last_drive: last_drive.map(RecentJson::from),
        last_charge: last_charge.map(RecentJson::from),
        month: facts(month),
        telemetry_notice: notice.map(NoticeJson::from),
        last_error: last_error.filter(|text| !text.is_empty()),
    }))
}

fn facts(rows: Vec<(&'static str, String)>) -> Vec<FactJson> {
    rows.into_iter()
        .map(|(label, value)| FactJson {
            label: label.to_owned(),
            value,
        })
        .collect()
}

/// The generated document. Test-only: the server serves the committed copy.
#[cfg(test)]
pub(crate) mod doc {
    use utoipa::openapi::security::{
        ApiKey, ApiKeyValue, HttpAuthScheme, HttpBuilder, SecurityScheme,
    };
    use utoipa::{Modify, OpenApi};

    use super::{__path_info, __path_me, __path_summary, API_VERSION};

    struct Security;

    impl Modify for Security {
        fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
            let components = openapi.components.get_or_insert_with(Default::default);
            components.add_security_scheme(
                "bearer",
                SecurityScheme::Http(HttpBuilder::new().scheme(HttpAuthScheme::Bearer).build()),
            );
            components.add_security_scheme(
                "session",
                SecurityScheme::ApiKey(ApiKey::Cookie(ApiKeyValue::with_description(
                    crate::identity::SESSION_COOKIE,
                    "Signed-in browser session (same origin only). Read routes; \
                     state-changing routes also need the X-CSRF-Token header from /api/v1/me.",
                ))),
            );
        }
    }

    #[derive(OpenApi)]
    #[openapi(
        info(
            title = "tesla-logger API",
            description = "JSON API of the self-hosted tesla-rs logger, used by Tailsa and Home Assistant.",
            license(name = "AGPL-3.0-only")
        ),
        paths(
            info,
            me,
            super::super::admin::debug,
            super::super::account::session_state,
            super::super::account::sign_in,
            super::super::account::sign_out,
            super::super::account::security,
            super::super::account::change_password,
            super::super::account::start_totp,
            super::super::account::confirm_totp,
            super::super::account::sudo,
            super::super::account::passkey_start,
            super::super::account::passkey_finish,
            super::super::account::revoke_device,
            super::super::account::revoke_session,
            super::super::account::create_token,
            super::super::account::revoke_token,
            super::super::account::create_user,
            super::super::account::set_access,
            super::super::auth::refresh,
            summary,
            super::super::api::list_vehicles,
            super::super::api::vehicle,
            super::super::api::vehicle_state,
            super::super::api::fleet_usage,
            super::super::api::list_drives,
            super::super::api::drive_detail,
            super::super::api::list_charges,
            super::super::api::charge_detail,
            super::super::api::stats,
            super::super::api::geofences,
            super::super::stats::series,
            super::super::stats::consumption_by_temp,
            super::super::stats::api_quality,
            super::super::trips::api_drives,
            super::super::trips::api_charges,
            super::super::trips::api_split_candidates,
            super::super::writes::edit_drive,
            super::super::writes::recompute_drive,
            super::super::writes::split_drive,
            super::super::writes::merge_drives,
            super::super::writes::trash_drive,
            super::super::writes::restore_drive,
            super::super::writes::purge_drive,
            super::super::writes::edit_charge,
            super::super::writes::trash_charge,
            super::super::writes::manual_charge,
            super::super::writes::recompute_all,
            super::super::wheels::wheels,
            super::super::wheels::save_wheel,
            super::super::admin::settings,
            super::super::admin::save_setting,
            super::super::admin::system,
            super::super::admin::resume_fleet,
            super::super::admin::add_account,
            super::super::admin::disconnect_account,
            super::super::admin::connection,
            super::super::admin::register_partner,
            super::super::admin::resend_telemetry,
            super::super::admin::refresh_fleet,
            super::super::admin::disconnect_fleet,
            super::super::admin::delete_vehicle,
        ),
        security(("bearer" = []), ("session" = [])),
        modifiers(&Security),
        tags(
            (name = "meta", description = "Versions and the signed-in user"),
            (name = "read", description = "Read-only vehicle, drive, charge and statistics data"),
            (name = "write", description = "Edits, for a signed-in browser session only (X-CSRF-Token required); API tokens are read-only"),
            (name = "admin", description = "Settings, system and Tesla connection, for a signed-in browser session only, with the console's admin and sudo rules")
        )
    )]
    struct ApiDoc;

    /// The OpenAPI document, pretty-printed with a trailing newline.
    pub(crate) fn openapi_json() -> String {
        let mut doc = ApiDoc::openapi();
        doc.info.version = format!("{API_VERSION}.0.0");
        match doc.to_pretty_json() {
            Ok(text) => format!("{text}\n"),
            Err(err) => {
                tracing::error!(error = %err, "openapi serialisation failed");
                String::new()
            }
        }
    }
}
