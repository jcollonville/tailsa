// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! JSON contract for Tailsa, the Lit web app served at the root.
//!
//! Since API version 2 the responses carry values and codes, never sentences:
//! the web app words and formats them in the user's language. Free text that
//! comes from the user or from Tesla (names, addresses, error messages) passes
//! through unchanged.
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

use super::markup::Status;
use super::{ApiError, ErrorBody};
use crate::app::AppState;

/// Major version of the JSON API. Bumped on breaking changes only.
pub(crate) const API_VERSION: u32 = 2;

/// Minor version of the JSON API, reset to 0 with each major. Bumped by every additive
/// change (new route, field, optional parameter or enum value). It is the minor of
/// `info.version` in `openapi.json`, which Tailsa compares with the one it was built for.
pub(crate) const API_MINOR: u32 = 1;

/// Git revision baked in at build time (`TAILSA_REVISION`), `unknown` otherwise.
pub(crate) const SERVER_REVISION: &str = match option_env!("TAILSA_REVISION") {
    Some(revision) => revision,
    None => "unknown",
};

#[derive(Serialize, ToSchema)]
pub(crate) struct InfoJson {
    /// Major API version; Tailsa refuses to run against another one.
    pub api_version: u32,
    /// Additive revision within the major version; a client built for a higher minor may
    /// lack some features. Absent from loggers older than minor 1.
    pub api_minor: u32,
    pub server_version: &'static str,
    pub server_revision: &'static str,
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
pub(crate) async fn info(State(_app): State<AppState>) -> Json<InfoJson> {
    Json(InfoJson::current())
}

impl InfoJson {
    pub(crate) fn current() -> Self {
        Self {
            api_version: API_VERSION,
            api_minor: API_MINOR,
            server_version: env!("CARGO_PKG_VERSION"),
            server_revision: SERVER_REVISION,
        }
    }
}

#[derive(Serialize, ToSchema)]
pub(crate) struct MeJson {
    pub username: String,
    pub admin: bool,
    /// Deprecated: always false. Sudo mode is gone; the sensitive actions ask for the
    /// password in their own request (`current_password`).
    #[schema(deprecated)]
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
        sudo: false,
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

#[derive(Serialize, ToSchema)]
pub(crate) struct PlaceJson {
    /// Geofence name, or the address without its house number.
    pub name: String,
    pub detail: Option<String>,
    /// One short line: the geofence name, or the abbreviated street and the town.
    pub short: String,
    /// `name` is a geofence (Home, Work…).
    pub geofence: bool,
}

impl From<super::format::Place> for PlaceJson {
    fn from(place: super::format::Place) -> Self {
        Self {
            short: place.short(),
            geofence: place.geofence,
            name: place.name,
            detail: place.detail,
        }
    }
}

/// A telemetry problem for one vehicle.
#[derive(Serialize, ToSchema)]
pub(crate) struct NoticeJson {
    /// `true` for a problem (role `alert`), `false` for information.
    pub alert: bool,
    /// `silent_while_online`, `config_skipped`, `config_missing`,
    /// `retry_scheduled`, `listener_error` or `tls_rejected`.
    pub kind: &'static str,
    /// Tesla's skip reason code (`missing_key`, `unsupported_hardware`,
    /// `unsupported_firmware`, `max_configs` or another), or the receiver's error.
    pub detail: Option<String>,
    /// Refused TLS handshakes, for `tls_rejected`.
    pub count: Option<u64>,
}

impl From<crate::telemetry_health::HealthNotice> for NoticeJson {
    fn from(notice: crate::telemetry_health::HealthNotice) -> Self {
        Self {
            alert: notice.alert,
            kind: notice.kind,
            detail: notice.detail,
            count: notice.count,
        }
    }
}

/// What the car reports now, beyond its status.
#[derive(Serialize, ToSchema)]
pub(crate) struct LiveJson {
    /// While driving.
    pub speed_kmh: Option<f64>,
    /// While charging.
    pub charger_power_kw: Option<f64>,
    pub charge_energy_added_kwh: Option<f64>,
    /// Time to reach the charge limit, while charging.
    pub time_to_full_s: Option<i64>,
    /// DC (Supercharger) session.
    pub is_dc: Option<bool>,
    pub locked: Option<bool>,
    pub inside_temp_c: Option<f64>,
    pub outside_temp_c: Option<f64>,
    pub odometer_km: Option<f64>,
    pub sentry: Option<bool>,
    pub climate_on: Option<bool>,
    /// Tyre pressures in bar, when the car reports them.
    pub tyres_bar: Option<super::overview::TyresJson>,
    /// Per-wheel last measurement and TPMS warnings, and the recommended pressures, when the
    /// car has reported any. Absent (null) from an older logger or before the first report.
    pub tyres_detail: Option<super::overview::TyresDetailJson>,
    pub software_version: Option<String>,
    /// A software update is available, downloading or ready to install.
    pub update_available: bool,
    /// The plug state is too old to trust.
    pub charge_unknown: bool,
    pub data_source: crate::telemetry_health::DataSource,
    /// Seconds since the car confirmed each control state; `null` when never confirmed.
    pub age_s: super::commands::ControlAges,
}

/// Everything the overview and fleet cards show for one vehicle.
#[derive(Serialize, ToSchema)]
pub(crate) struct SummaryJson {
    pub id: i64,
    pub vin: String,
    /// Name given in the Tesla app; absent when the car has none.
    pub name: Option<String>,
    pub model: Option<String>,
    pub trim: Option<String>,
    pub status: StatusKey,
    pub battery_pct: Option<f64>,
    pub limit_pct: Option<f64>,
    pub range_km: Option<f64>,
    pub live: LiveJson,
    /// Charge schedule; absent when nothing is scheduled.
    pub schedule: Option<super::format::Schedule>,
    pub place: Option<PlaceJson>,
    /// Last time the car reported data.
    pub updated_at: Option<String>,
    /// Same-origin car PNG (`/api/v1/vehicles/{id}/car.png`), always set for a
    /// visible vehicle. Official Tesla render when available, else the embedded
    /// silhouette (`?v=placeholder`).
    pub image_url: Option<String>,
    /// Projected mini-map; no coordinates leave the server.
    pub mini_map: super::viz::MiniMapModel,
    pub last_drive: Option<super::overview::RecentDriveJson>,
    pub last_charge: Option<super::overview::RecentChargeJson>,
    /// This month's totals for the vehicle.
    pub month: super::overview::MonthJson,
    /// The last 30 days, ending now.
    pub last_30_days: super::overview::MonthJson,
    /// Everything recorded for the vehicle.
    pub totals: super::overview::TotalsJson,
    pub telemetry_notice: Option<NoticeJson>,
    /// Last error Tesla or the poller reported, as received.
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
    let row: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT v.vin, NULLIF(v.name, ''), s.last_error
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
    let Some((vin, name, last_error)) = row else {
        return Err(ApiError::NotFound);
    };
    let tz = super::format::zone(&app, Some(id)).await;
    let (last_drive, last_charge, car, month, notice) = tokio::join!(
        super::overview::recent_drive(&app, id),
        super::overview::recent_charge(&app, id),
        super::overview::car_card(&app, id),
        super::overview::month(&app, id, tz),
        super::overview::telemetry_notice(&app, id),
    );
    let (last_30_days, totals, extra, ages) = tokio::join!(
        super::overview::since(&app, id, chrono::Utc::now() - chrono::Duration::days(30)),
        super::overview::totals(&app, id),
        super::overview::extra(&app, id),
        super::commands::control_ages(&app.inner.db, id),
    );
    let age_s = ages.map_err(|_| ApiError::Internal)?;
    let image_url = Some(match car.look.render.as_ref() {
        Some(spec) => format!("/api/v1/vehicles/{id}/car.png?v={}", spec.version()),
        None => format!(
            "/api/v1/vehicles/{id}/car.png?v={}",
            super::render::PLACEHOLDER_VERSION
        ),
    });
    Ok(Json(SummaryJson {
        id,
        vin,
        name,
        model: car.look.model.map(str::to_owned),
        trim: car.trim,
        status: car.status.into(),
        battery_pct: car.battery_pct,
        limit_pct: car.limit_pct,
        range_km: car.range_km,
        live: LiveJson {
            speed_kmh: car.speed_kmh,
            charger_power_kw: car.charger_power_kw,
            charge_energy_added_kwh: car.charge_energy_added_kwh,
            time_to_full_s: car.time_to_full_s,
            is_dc: car.is_dc,
            locked: car.locked,
            inside_temp_c: car.inside_temp_c,
            outside_temp_c: car.outside_temp_c,
            odometer_km: car.odometer_km,
            sentry: car.sentry,
            climate_on: extra.climate_on,
            tyres_bar: extra.tyres,
            tyres_detail: extra.tyres_detail,
            software_version: car.software_version,
            update_available: extra.update_available,
            charge_unknown: car.charge_unknown,
            data_source: car.data_source,
            age_s,
        },
        schedule: car.schedule,
        place: car.place.map(PlaceJson::from),
        updated_at: car.updated_iso,
        image_url,
        mini_map: car.map,
        last_drive,
        last_charge,
        month,
        last_30_days,
        totals,
        telemetry_notice: notice.map(NoticeJson::from),
        last_error: last_error.filter(|text| !text.is_empty()),
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/vehicles/{id}/location",
    tag = "read",
    params(("id" = i64, Path, description = "Vehicle id")),
    responses(
        (status = 200, body = super::overview::LocationJson),
        (status = 404, description = "Unknown vehicle, or no known position", body = ErrorBody)
    )
)]
pub(crate) async fn location(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<super::overview::LocationJson>, ApiError> {
    if id <= 0 || !super::vehicle_visible(id) {
        return Err(ApiError::NotFound);
    }
    super::overview::location(&app, id)
        .await
        .map(Json)
        .ok_or(ApiError::NotFound)
}

/// The generated document. Test-only: the server serves the committed copy.
#[cfg(test)]
pub(crate) mod doc {
    use utoipa::openapi::security::{
        ApiKey, ApiKeyValue, HttpAuthScheme, HttpBuilder, SecurityScheme,
    };
    use utoipa::{Modify, OpenApi};

    use super::{__path_info, __path_me, __path_summary, API_MINOR, API_VERSION};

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
            title = "Tailsa server API",
            description = "JSON API of the self-hosted Tailsa server, used by the Tailsa apps and Home Assistant.",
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
            super::super::account::update_user,
            super::super::account::delete_user,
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
            super::super::commands::send_command,
            super::super::commands::wake_vehicle,
            super::location,
            super::super::commands::controls,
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
            super::super::admin::backup,
            super::super::admin::resume_fleet,
            super::super::admin::add_account,
            super::super::admin::disconnect_account,
            super::super::admin::connection,
            super::super::admin::register_partner,
            super::super::admin::resend_telemetry,
            super::super::admin::refresh_fleet,
            super::super::admin::disconnect_fleet,
            super::super::admin::delete_vehicle,
            crate::install::setup_status,
            crate::install::setup_submit,
        ),
        security(("bearer" = []), ("session" = [])),
        modifiers(&Security),
        tags(
            (name = "meta", description = "Versions and the signed-in user"),
            (name = "read", description = "Read-only vehicle, drive, charge and statistics data"),
            (name = "write", description = "Edits, for a signed-in browser session only (X-CSRF-Token required); API tokens are read-only"),
            (name = "admin", description = "Settings, system and Tesla connection, for a signed-in browser session only, with the console's admin rules"),
            (name = "setup", description = "First-run wizard while the logger waits for Tesla application settings and the first admin account; only available before normal start")
        )
    )]
    struct ApiDoc;

    /// The OpenAPI document, pretty-printed with a trailing newline.
    pub(crate) fn openapi_json() -> String {
        let mut doc = ApiDoc::openapi();
        doc.info.version = format!("{API_VERSION}.{API_MINOR}.0");
        match doc.to_pretty_json() {
            Ok(text) => format!("{text}\n"),
            Err(err) => {
                tracing::error!(error = %err, "openapi serialisation failed");
                String::new()
            }
        }
    }
}
