// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

use std::collections::HashMap;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use chrono::{Datelike, Utc};
use tesla_auth::{CallbackParams, ExposeSecret, TokenStore};
use zeroize::Zeroize;

use super::{cookie, ui_session};
use crate::accounts::{self, TokenPublic};
use crate::app::{AppState, PendingLogin};
use crate::crypto::{public_key_fingerprint, random_token, sha256_hex};

/// What remains of the server-rendered console: Tesla OAuth, exports and downloads.
/// Every page is now Tailsa's (`web.rs`).
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/v/{id}/car.png", get(super::render::car_png))
        .route("/v/{id}/drives.csv", get(super::trips::drives_csv))
        .route("/v/{id}/charges.csv", get(super::trips::charges_csv))
        .route("/system/backup", get(backup))
        .route("/auth/login", get(oauth_start))
        .route("/auth/callback", get(oauth_callback))
        .route("/auth/callback/complete", get(oauth_complete))
        .route("/tiles/p/{*path}", get(super::tiles::proxy))
}

#[derive(Clone, sqlx::FromRow)]
pub(crate) struct VehicleRow {
    pub(crate) id: i64,
    account_id: Option<i64>,
}

pub(crate) struct Page {
    pub(crate) session_id: String,
    pub(crate) vehicles: Vec<VehicleRow>,
    pub(crate) admin: bool,
    pub(crate) sudo: bool,
}

/// What the connection guide shows, shared by the console and Tailsa.
pub(super) struct ConnectionModel {
    pub shared_names: Vec<String>,
    pub shared_ok: bool,
    pub report: crate::connection::Report,
}

/// Build the connection guide for one vehicle, or the main account.
pub(super) async fn connection_model(
    app: &AppState,
    page: &Page,
    vehicle_id: Option<i64>,
) -> ConnectionModel {
    let account_id = vehicle_id
        .and_then(|id| {
            page.vehicles
                .iter()
                .find(|vehicle| vehicle.id == id)
                .and_then(|vehicle| vehicle.account_id)
        })
        .unwrap_or(app.inner.fleet_account_id);
    let fleet_account = accounts::load_account(&app.inner.db, account_id)
        .await
        .ok()
        .flatten();
    let fleet_token = app.inner.fleet_store.public_view().await;
    let shared = match accounts::vehicles_for_account(&app.inner.db, account_id).await {
        Ok(rows) => Ok(rows),
        Err(err) => {
            tracing::warn!(
                error = %crate::error::redact_secrets(&err.to_string()),
                "account vehicles could not be listed"
            );
            Err(())
        }
    };
    let shared_names = shared.as_ref().map(|rows| {
        rows.iter()
            .filter(|vehicle| Some(vehicle.id) != vehicle_id)
            .map(|vehicle| vehicle.name.clone())
            .collect::<Vec<_>>()
    });
    ConnectionModel {
        shared_names: shared_names.clone().unwrap_or_default(),
        shared_ok: shared_names.is_ok(),
        report: connection_report(app, page, account_id, &fleet_token, fleet_account.as_ref())
            .await,
    }
}

async fn connection_report(
    app: &AppState,
    page: &Page,
    account_id: i64,
    fleet_token: &TokenPublic,
    fleet_account: Option<&accounts::TeslaAccount>,
) -> crate::connection::Report {
    refresh_partner(app).await;
    let rows = named_vins(&app.inner.db, account_id).await;
    let vins = rows.iter().map(|row| row.vin.clone()).collect::<Vec<_>>();
    if fleet_token.present {
        refresh_pairing(app, &vins).await;
    }
    let (partner, pairing) = {
        let cache = app.inner.links.lock().await;
        (cache.partner.clone(), cache.pairing.clone())
    };
    let archive = &app.inner.archive;
    let mut vehicles = Vec::new();
    for row in rows {
        let (skip_reason, config_pushed) = if let Some(target) = archive.telemetry.as_ref() {
            (
                target.skip_reason(&row.vin).await,
                target.is_configured(&row.vin).await,
            )
        } else {
            (None, false)
        };
        let activity: Option<String> =
            sqlx::query_scalar("SELECT activity FROM vehicle_state WHERE vehicle_id = $1")
                .bind(row.id)
                .fetch_optional(&app.inner.db)
                .await
                .ok()
                .flatten();
        let asleep = activity.as_deref() == Some("asleep");
        let online = matches!(
            activity.as_deref(),
            Some("online" | "driving" | "charging" | "updating")
        );
        let (health, health_tone) = if archive.telemetry.is_some() {
            let state = archive.vehicle_health(&row.vin, asleep, online).await;
            (Some(state.code()), state.tone())
        } else {
            (None, "")
        };
        vehicles.push(crate::connection::VehicleInput {
            id: row.id,
            name: row.name,
            key: pairing
                .get(&row.vin)
                .copied()
                .unwrap_or(crate::connection::KeyState::Unknown),
            skip_reason,
            config_pushed,
            last_message_age: archive.telemetry_age(&row.vin).await,
            health,
            health_tone,
        });
    }
    let secret_set = !tesla_auth::ExposeSecret::expose_secret(&app.inner.config.client_secret)
        .trim()
        .is_empty();
    crate::connection::build(&crate::connection::Input {
        now: Utc::now(),
        fleet_present: fleet_token.present,
        fleet_readable: fleet_token.readable,
        fleet_expires: fleet_token.expires_at,
        scopes: fleet_token.scopes.clone(),
        refresh_failed: fleet_account.is_some_and(|account| account.status == "error"),
        partner,
        public_key_published: app.inner.public_key_pem.contains("BEGIN PUBLIC KEY"),
        domain: app.inner.config.domain.clone(),
        redirect_uri: app.inner.config.redirect_uri.clone(),
        client_configured: !app.inner.config.client_id.trim().is_empty() && secret_set,
        client_id: app.inner.config.client_id.clone(),
        region: app.inner.config.region,
        fingerprint: public_key_fingerprint(&app.inner.public_key_pem),
        telemetry_enabled: app.inner.config.telemetry_enabled,
        telemetry_port: app.inner.config.telemetry_port,
        fresh_for: archive.telemetry_fresh_for,
        is_admin: page.admin,
        vehicles,
    })
}

#[derive(sqlx::FromRow)]
struct NamedVin {
    id: i64,
    name: String,
    vin: String,
}

async fn named_vins(pool: &sqlx::PgPool, account_id: i64) -> Vec<NamedVin> {
    sqlx::query_as(
        "SELECT id, COALESCE(NULLIF(name, ''), 'Tesla ' || id::text) AS name, vin
         FROM vehicles WHERE account_id = $1 ORDER BY id",
    )
    .bind(account_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default()
}

async fn refresh_partner(app: &AppState) {
    if app
        .inner
        .links
        .lock()
        .await
        .partner_fresh(Duration::from_secs(300))
    {
        return;
    }
    let state = match tokio::time::timeout(
        Duration::from_secs(3),
        crate::partner::lookup(&app.inner.config),
    )
    .await
    {
        Ok(Ok(state)) => state,
        Ok(Err(err)) => {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "partner domain could not be checked"
            );
            crate::connection::PartnerState::Unknown {
                reason: crate::connection::PartnerUnknown::Failed,
            }
        }
        Err(_) => crate::connection::PartnerState::Unknown {
            reason: crate::connection::PartnerUnknown::TimedOut,
        },
    };
    let mut cache = app.inner.links.lock().await;
    cache.partner = state;
    cache.partner_at = Some(Instant::now());
}

async fn refresh_pairing(app: &AppState, vins: &[String]) {
    if vins.is_empty()
        || app
            .inner
            .links
            .lock()
            .await
            .pairing_fresh(Duration::from_secs(60))
    {
        return;
    }
    let token = match app.inner.session.access_token().await {
        Ok(token) => token,
        Err(err) => {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "fleet token was not available for virtual-key status"
            );
            return;
        }
    };
    let Ok(client) = tesla_fleet_api::FleetClient::for_region(
        app.inner.config.region,
        tesla_fleet_api::BearerToken::new(tesla_auth::ExposeSecret::expose_secret(&token)),
    ) else {
        return;
    };
    let Ok(Ok(status)) =
        tokio::time::timeout(Duration::from_secs(3), client.fleet_status(vins)).await
    else {
        tracing::warn!("virtual-key status could not be read");
        return;
    };
    let mut pairing = std::collections::BTreeMap::new();
    for vin in vins {
        let state = if status.key_paired_vins.iter().any(|item| item == vin) {
            crate::connection::KeyState::Paired
        } else if status.unpaired_vins.iter().any(|item| item == vin) {
            crate::connection::KeyState::Unpaired
        } else {
            crate::connection::KeyState::Unknown
        };
        pairing.insert(vin.clone(), state);
    }
    let mut cache = app.inner.links.lock().await;
    cache.pairing = pairing;
    cache.pairing_at = Some(Instant::now());
}

/// Register the partner domain with Tesla (admin only).
pub(super) async fn partner_core(app: &AppState, admin: bool) -> Result<(), &'static str> {
    if !admin {
        return Err("an administrator must register the domain");
    }
    match crate::partner::register(&app.inner.config).await {
        Ok(()) => {
            let mut cache = app.inner.links.lock().await;
            cache.partner = crate::connection::PartnerState::Registered;
            cache.partner_at = Some(Instant::now());
            Ok(())
        }
        Err(err) => {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "partner domain was not registered"
            );
            Err("domain registration was refused")
        }
    }
}

/// Push the Fleet Telemetry configuration again (console and Tailsa).
pub(super) async fn telemetry_core(app: &AppState) -> Result<(), &'static str> {
    if !app.inner.config.telemetry_enabled {
        return Err("telemetry is not enabled");
    }
    let gate = crate::budget::gate(&app.inner.db, super::api::budget_query(app, Utc::now())).await;
    if gate.blocks_vehicle_data() || gate.cap_reached() {
        return Err("the Fleet budget is paused");
    }
    let Some(target) = app.inner.archive.telemetry.as_ref() else {
        return Err("the telemetry certificate is not loaded");
    };
    target.force().await;
    let Ok(fleet) = crate::ingest::FleetPoll::connect(
        app.inner.config.region,
        std::sync::Arc::clone(&app.inner.session),
        app.inner.debug.clone(),
    )
    .map(|poll| poll.with_signing(crate::app::signing_from(&app.inner.config))) else {
        return Err("the Fleet client could not be opened");
    };
    let rows = named_vins(&app.inner.db, app.inner.fleet_account_id).await;
    let vehicles = rows
        .into_iter()
        .map(|row| crate::ingest::Summary {
            vin: row.vin,
            tesla_id: 0,
            legacy_vehicle_id: None,
            name: Some(row.name),
            presence: crate::state::Presence::Online,
        })
        .collect::<Vec<_>>();
    crate::ingest::subscribe_telemetry(&fleet, &app.inner.archive, &vehicles, false).await;
    if target.last_error().await.is_some() {
        return Err("the configuration was not sent");
    }
    Ok(())
}

/// Effective settings with their editable key ("" when read-only).
/// One row of the effective settings table.
pub(super) struct SettingRow {
    pub key: &'static str,
    pub value: Option<String>,
    pub source: &'static str,
    /// Listed in the registry, so an admin may change it here.
    pub editable: bool,
}

pub(super) fn settings_rows(app: &AppState, admin: bool) -> Vec<SettingRow> {
    let snap = app.inner.runtime.snapshot();
    app.inner
        .config
        .public_settings(admin)
        .into_iter()
        .map(|row| {
            let editable = crate::settings::REGISTRY
                .iter()
                .any(|spec| spec.key == row.key);
            let (value, source) = if editable {
                let effective =
                    crate::settings::effective_row(&app.inner.config, &snap, row.key, row.value);
                (effective.value, effective.source)
            } else {
                (row.value, row.source)
            };
            SettingRow {
                key: row.key,
                value,
                source,
                editable,
            }
        })
        .collect()
}

/// Facts the System screen shows.
#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct SystemFacts {
    /// Size of the database on disk; absent when it could not be read.
    pub database_bytes: Option<i64>,
    pub migrations: i64,
    pub default_rows: i64,
    /// `default_partition` or `partition_horizon`.
    pub storage_alert: Option<&'static str>,
    /// `local`, `oidc` or `both`, as configured.
    pub auth_mode: String,
    pub oidc_configured: bool,
    pub proxy_allowlist: usize,
    pub fleet: FleetFacts,
    pub accounts: Vec<AccountFacts>,
    pub cursors: Vec<CursorFacts>,
}

/// Fleet API budget.
#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct FleetFacts {
    /// Why `vehicle_data` is paused: `daily_cap`, `monthly_cap`, `billing` or `counters`.
    pub pause: Option<&'static str>,
    pub billing_paused: bool,
    pub today_calls: i64,
    pub today_cost_usd: f64,
    pub month_calls: i64,
    pub month_cost_usd: f64,
    pub daily_cap: i64,
    pub monthly_cap: i64,
    /// Tesla has been rejecting calls since then (billing limit).
    pub blocked_since: Option<chrono::DateTime<chrono::Utc>>,
    pub next_probe: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct AccountFacts {
    pub id: i64,
    pub label: String,
    /// `connected`, `disconnected`, `error` or `pending`.
    pub status: String,
}

#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct CursorFacts {
    pub source: String,
    pub cursor: i64,
}

pub(super) async fn system_facts(app: &AppState) -> SystemFacts {
    let size: Option<i64> = sqlx::query_scalar("SELECT pg_database_size(current_database())")
        .fetch_one(&app.inner.db)
        .await
        .ok();
    let default_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM positions_default")
        .fetch_one(&app.inner.db)
        .await
        .unwrap_or(0);
    let migrations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&app.inner.db)
        .await
        .unwrap_or(0);
    let cursors: Vec<(String, i64)> =
        sqlx::query_as("SELECT source, cursor_id FROM import_cursors ORDER BY source")
            .fetch_all(&app.inner.db)
            .await
            .unwrap_or_default();
    let accounts: Vec<(i64, String, String)> =
        sqlx::query_as("SELECT id, label, status FROM tesla_accounts ORDER BY id")
            .fetch_all(&app.inner.db)
            .await
            .unwrap_or_default();
    let gate = crate::budget::gate(
        &app.inner.db,
        super::api::budget_query(app, chrono::Utc::now()),
    )
    .await;
    app.inner.debug.set_budget_banner(gate.debug_line());
    SystemFacts {
        database_bytes: size,
        migrations,
        default_rows,
        storage_alert: crate::system::storage_alert(default_rows, chrono::Utc::now().year()),
        auth_mode: app.inner.config.auth_mode.clone(),
        oidc_configured: app.inner.config.oidc_issuer.is_some(),
        proxy_allowlist: app.inner.config.proxy_allowlist.len(),
        fleet: FleetFacts {
            pause: gate.pause.map(crate::budget::PauseKind::as_str),
            billing_paused: gate.pause == Some(crate::budget::PauseKind::Billing),
            today_calls: gate.today_calls,
            today_cost_usd: gate.today_cost_usd(),
            month_calls: gate.month_calls,
            month_cost_usd: gate.month_cost_usd(),
            daily_cap: gate.daily_cap,
            monthly_cap: gate.monthly_cap,
            blocked_since: gate.block.as_ref().map(|block| block.since),
            next_probe: gate.block.as_ref().map(|block| block.next_probe),
        },
        accounts: accounts
            .into_iter()
            .map(|(id, label, status)| AccountFacts { id, label, status })
            .collect(),
        cursors: cursors
            .into_iter()
            .map(|(source, cursor)| CursorFacts { source, cursor })
            .collect(),
    }
}

/// Clear the Fleet billing pause. The caller checks admin.
pub(super) async fn resume_core(app: &AppState) -> Result<(), &'static str> {
    if let Err(err) = crate::budget::resume_billing(&app.inner.db).await {
        tracing::warn!(error = %err, "fleet billing pause was not cleared");
        return Err("resume failed");
    }
    let gate = crate::budget::gate(
        &app.inner.db,
        super::api::budget_query(app, chrono::Utc::now()),
    )
    .await;
    app.inner.debug.set_budget_banner(gate.debug_line());
    Ok(())
}

async fn backup(State(app): State<AppState>, headers: HeaderMap) -> Response {
    let Some(principal) = ui_session(&app, &headers).await else {
        return Redirect::to("/").into_response();
    };
    if !principal.is_admin() || !principal.sudo_active() {
        return (StatusCode::FORBIDDEN, "sudo required").into_response();
    }
    let Ok(mut command) = crate::system::pg_dump_command(&app.inner.config.database_url) else {
        return (StatusCode::BAD_GATEWAY, "pg_dump failed").into_response();
    };
    let output = command.output();
    match output {
        Ok(output) if output.status.success() => {
            let mut response = output.stdout.into_response();
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/sql"),
            );
            response.headers_mut().insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"tesla-logger.sql\""),
            );
            response
        }
        _ => (StatusCode::BAD_GATEWAY, "pg_dump failed").into_response(),
    }
}

/// Add an empty Fleet account row. The caller checks admin and sudo.
pub(super) async fn add_account_core(app: &AppState, label: &str) -> Result<(), &'static str> {
    let label = label.trim();
    if label.is_empty() {
        return Err("label required");
    }
    if label.chars().count() > 80 {
        return Err("label too long");
    }
    sqlx::query("INSERT INTO tesla_accounts (label, kind) VALUES ($1, 'fleet')")
        .bind(label)
        .execute(&app.inner.db)
        .await
        .map(|_| ())
        .map_err(|err| {
            tracing::warn!(error = %crate::error::redact_secrets(&err.to_string()), "account was not added");
            "account was not added"
        })
}

/// Forget one account's tokens. Returns whether a row changed. The caller
/// checks admin and sudo.
pub(super) async fn disconnect_account_core(app: &AppState, id: i64) -> Result<bool, &'static str> {
    sqlx::query(
        "UPDATE tesla_accounts SET tokens = NULL, status = 'disconnected', last_error = NULL WHERE id = $1",
    )
    .bind(id)
    .execute(&app.inner.db)
    .await
    .map(|done| done.rows_affected() > 0)
    .map_err(|err| {
        tracing::warn!(error = %crate::error::redact_secrets(&err.to_string()), "account was not disconnected");
        "account was not disconnected"
    })
}

/// Starts a remembered-device family for a full sign-in. A failure only
/// means the device is not remembered; the session stays valid.
pub(super) async fn remember_device(
    app: &AppState,
    headers: &HeaderMap,
    issued: &crate::identity::IssuedSession,
    ip: &str,
    response: &mut Response,
) {
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let token = crate::devices::issue(
        &app.inner.db,
        issued.user_id,
        &sha256_hex(&issued.id),
        agent,
        ip,
    )
    .await;
    if let Ok(Ok(cookie)) = token.map(|token| HeaderValue::from_str(&token.cookie())) {
        response.headers_mut().append(header::SET_COOKIE, cookie);
    } else {
        tracing::warn!("remembered device could not be issued");
    }
    if let Err(err) = crate::devices::purge(&app.inner.db).await {
        tracing::warn!(error = %crate::error::redact_secrets(&err.to_string()), "device purge failed");
    }
}

const OAUTH_PENDING_TTL: Duration = Duration::from_secs(10 * 60);
const OAUTH_PENDING_LIMIT: usize = 32;
const OAUTH_STATE_MAX: usize = 256;
const OAUTH_CODE_MAX: usize = 2_048;

/// Linking a Tesla account replaces the Fleet tokens of the whole logger:
/// admins only, and in sudo mode. An admin without sudo is sent to the form.
async fn oauth_start(State(app): State<AppState>, headers: HeaderMap) -> Response {
    let Some(principal) = ui_session(&app, &headers).await else {
        return Redirect::to("/").into_response();
    };
    if !principal.is_admin() {
        return oauth_text(
            StatusCode::FORBIDDEN,
            "only an admin can link a Tesla account",
        );
    }
    if !principal.sudo_active() {
        return Redirect::to("/security#sudo").into_response();
    }
    let pending = match app
        .inner
        .session
        .client()
        .begin_login(&tesla_auth::AuthorizeOptions {
            prompt: Some("login".to_owned()),
            locale: Some("en-US".to_owned()),
            ..tesla_auth::AuthorizeOptions::default()
        }) {
        Ok(pending) => pending,
        Err(err) => {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "tesla login could not start"
            );
            return oauth_text(StatusCode::BAD_REQUEST, "Tesla sign-in could not start");
        }
    };
    let url = pending.url().to_string();
    let state = pending.state().to_owned();
    let mut guard = app.inner.pending.lock().await;
    purge_expired(&mut guard);
    if guard.len() >= OAUTH_PENDING_LIMIT {
        return oauth_text(StatusCode::SERVICE_UNAVAILABLE, "too many sign-in attempts");
    }
    guard.insert(
        state,
        PendingLogin {
            authorization: pending,
            session_hash: sha256_hex(&principal.raw_id),
            created: Instant::now(),
        },
    );
    drop(guard);
    Redirect::to(&url).into_response()
}

/// Cross-site return from `auth.tesla.com`. The browser does not send the
/// `SameSite=Strict` session cookie on this navigation, so the login is finished
/// by a same-origin hop that does.
async fn oauth_callback(request: axum::extract::Request) -> Response {
    let query = request.uri().query().unwrap_or("");
    let Some(target) = hop_target(query) else {
        return oauth_text(StatusCode::BAD_REQUEST, "missing oauth state");
    };
    let target = escape_attr(&target);
    let html = format!(
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><meta http-equiv=\"refresh\" content=\"0; url={target}\"><title>Continue</title></head><body><p><a href=\"{target}\">Continue</a></p></body></html>"
    );
    let mut response = (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        )],
        html,
    )
        .into_response();
    stamp_oauth(&mut response);
    response
}

async fn oauth_complete(State(app): State<AppState>, request: axum::extract::Request) -> Response {
    let headers = request.headers().clone();
    let Some(principal) = ui_session(&app, &headers).await else {
        return oauth_text(StatusCode::UNAUTHORIZED, "sign in to the logger first");
    };
    // Sudo was checked when the sign-in started, and the pending login is bound
    // to this session. The role is checked again: it may have been withdrawn.
    if !principal.is_admin() {
        return oauth_text(
            StatusCode::FORBIDDEN,
            "only an admin can link a Tesla account",
        );
    }
    let query = request.uri().query().unwrap_or("");
    let params = CallbackParams::from_query(query);
    let Some(state) = params.state.clone() else {
        return oauth_text(StatusCode::BAD_REQUEST, "missing oauth state");
    };
    if state.is_empty() || state.len() > OAUTH_STATE_MAX {
        return oauth_text(StatusCode::BAD_REQUEST, "missing oauth state");
    }
    let session_hash = sha256_hex(&principal.raw_id);
    let pending = {
        let mut guard = app.inner.pending.lock().await;
        let Some(entry) = guard.get(&state) else {
            return oauth_text(StatusCode::BAD_REQUEST, "unknown oauth state");
        };
        if !crate::crypto::constant_time_eq(entry.session_hash.as_bytes(), session_hash.as_bytes())
        {
            return oauth_text(StatusCode::FORBIDDEN, "sign-in does not match this session");
        }
        if Instant::now().saturating_duration_since(entry.created) > OAUTH_PENDING_TTL {
            guard.remove(&state);
            return oauth_text(StatusCode::BAD_REQUEST, "oauth state expired");
        }
        guard.remove(&state)
    };
    let Some(pending) = pending else {
        return oauth_text(StatusCode::BAD_REQUEST, "unknown oauth state");
    };
    finish_login(&app, pending, params, &state).await
}

async fn finish_login(
    app: &AppState,
    pending: PendingLogin,
    params: CallbackParams,
    state: &str,
) -> Response {
    let mut code = params
        .code()
        .map(|value| value.expose_secret().to_owned())
        .unwrap_or_default();
    let result = app
        .inner
        .session
        .complete_login(&pending.authorization, params)
        .await;
    let response = match result {
        Ok(_) => {
            let mut response = Redirect::to("/connection").into_response();
            stamp_oauth(&mut response);
            response
        }
        Err(err) => {
            let mut secrets = Vec::new();
            if code.len() >= 4 {
                secrets.push(code.clone());
            }
            if state.len() >= 4 {
                secrets.push(state.to_owned());
            }
            let rendered = crate::logs::redact_line(&err.to_string(), &secrets);
            for secret in &mut secrets {
                secret.zeroize();
            }
            tracing::warn!(error = %rendered, "tesla login failed");
            oauth_text(StatusCode::BAD_GATEWAY, "Tesla sign-in failed")
        }
    };
    code.zeroize();
    response
}

fn hop_target(query: &str) -> Option<String> {
    let params = CallbackParams::from_query(query);
    let state = params.state.as_deref()?;
    if !oauth_token_ok(state, OAUTH_STATE_MAX) {
        return None;
    }
    if let Some(code) = params.code()
        && !oauth_token_ok(code.expose_secret(), OAUTH_CODE_MAX)
    {
        return None;
    }
    let mut serializer =
        url::form_urlencoded::Serializer::new(String::from("/auth/callback/complete?"));
    if let Some(code) = params.code() {
        serializer.append_pair("code", code.expose_secret());
    }
    serializer.append_pair("state", state);
    if let Some(error) = params.error.as_deref()
        && oauth_token_ok(error, 128)
    {
        serializer.append_pair("error", error);
    }
    if let Some(description) = params.error_description.as_deref() {
        let description: String = description.chars().take(200).collect();
        if !description.is_empty() && !description.chars().any(|ch| ch.is_control()) {
            serializer.append_pair("error_description", &description);
        }
    }
    Some(serializer.finish())
}

fn oauth_token_ok(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

fn purge_expired(pending: &mut HashMap<String, PendingLogin>) {
    let now = Instant::now();
    pending.retain(|_, entry| now.saturating_duration_since(entry.created) <= OAUTH_PENDING_TTL);
}

fn stamp_oauth(response: &mut Response) {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
}

fn oauth_text(status: StatusCode, message: &'static str) -> Response {
    let mut response = (status, message).into_response();
    stamp_oauth(&mut response);
    response
}

fn escape_attr(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Forget the Fleet tokens and stop telemetry; vehicle data stays.
pub(super) async fn disconnect_core(app: &AppState, confirm: &str) -> Result<(), &'static str> {
    if confirm != "disconnect" {
        return Err("confirm the disconnection");
    }
    let rows = named_vins(&app.inner.db, app.inner.fleet_account_id).await;
    stop_telemetry(app, &rows).await;
    if let Some(target) = app.inner.archive.telemetry.as_ref() {
        let vins = rows.iter().map(|row| row.vin.clone()).collect::<Vec<_>>();
        target.forget(&vins).await;
    }
    let fleet_cleared = match app.inner.fleet_store.clear().await {
        Ok(()) => true,
        Err(err) => {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "could not clear fleet tokens"
            );
            false
        }
    };
    app.inner.archive.gps.notify();
    {
        let mut cache = app.inner.links.lock().await;
        cache.pairing.clear();
        cache.pairing_at = None;
    }
    if !fleet_cleared {
        return Err("not all tokens were erased");
    }
    Ok(())
}

async fn stop_telemetry(app: &AppState, rows: &[NamedVin]) {
    if rows.is_empty() {
        return;
    }
    let Ok(token) = app.inner.session.access_token().await else {
        return;
    };
    let exposed = tesla_auth::ExposeSecret::expose_secret(&token);
    let Ok(client) = tesla_fleet_api::FleetClient::for_region(
        app.inner.config.region,
        tesla_fleet_api::BearerToken::new(exposed),
    ) else {
        return;
    };
    for row in rows {
        let Ok(tag) = tesla_fleet_api::VehicleTag::new(&row.vin) else {
            continue;
        };
        if let Err(err) = client.delete_fleet_telemetry_config(&tag).await
            && !matches!(err, tesla_fleet_api::FleetError::NotFound { .. })
        {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "telemetry config was not removed"
            );
        }
    }
}

/// Result of a confirmed vehicle deletion.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum VehicleDeletion {
    Deleted,
    Missing,
}

/// Delete one vehicle's data once the typed name matches. The caller checks
/// admin, sudo and visibility.
pub(super) async fn delete_vehicle_core(
    app: &AppState,
    id: i64,
    confirm: &str,
) -> Result<VehicleDeletion, &'static str> {
    let typed = confirm.trim();
    let stored: Option<(String,)> = sqlx::query_as(
        "SELECT COALESCE(NULLIF(name, ''), 'Tesla ' || id::text) FROM vehicles WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten();
    let Some((name,)) = stored else {
        return Ok(VehicleDeletion::Missing);
    };
    if typed.is_empty() || typed.len() > 120 || name.trim() != typed {
        return Err("the name does not match");
    }
    match crate::persist::delete_vehicle_data(&app.inner.db, id).await {
        Ok(true) => Ok(VehicleDeletion::Deleted),
        Ok(false) => Ok(VehicleDeletion::Missing),
        Err(err) => {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "vehicle data was not deleted"
            );
            Err("deletion failed")
        }
    }
}

/// Force a Fleet token refresh.
pub(super) async fn refresh_core(app: &AppState) -> Result<(), &'static str> {
    match app.inner.session.force_refresh().await {
        Ok(_) => Ok(()),
        Err(err) => {
            tracing::warn!(
                error = %crate::logs::redact_line(&err.to_string(), &[]),
                "fleet token refresh failed"
            );
            Err("Fleet refresh was refused")
        }
    }
}

pub(super) struct CsrfIssued(pub(super) String, pub(super) Option<HeaderValue>);

pub(super) fn ensure_csrf(app: &AppState, headers: &HeaderMap) -> Result<CsrfIssued, StatusCode> {
    if let Some(existing) = cookie(headers, "tl_csrf") {
        return Ok(CsrfIssued(existing.to_owned(), None));
    }
    let Ok(value) = random_token() else {
        return Err(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let cookie = format!(
        "tl_csrf={value}; HttpOnly; Path=/; Max-Age=43200; SameSite=Lax{}",
        secure_flag(app)
    );
    let header = HeaderValue::from_str(&cookie).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(CsrfIssued(value, Some(header)))
}

pub(super) fn csrf_ok(headers: &HeaderMap, form: &str) -> bool {
    cookie(headers, "tl_csrf").is_some_and(|cookie| {
        !form.is_empty() && crate::crypto::constant_time_eq(cookie.as_bytes(), form.as_bytes())
    })
}

pub(super) fn secure_flag(app: &AppState) -> &'static str {
    if app.inner.config.public_base_url.starts_with("https://") {
        "; Secure"
    } else {
        ""
    }
}

pub(crate) async fn signed_page(app: &AppState, headers: &HeaderMap) -> Option<Page> {
    let principal = ui_session(app, headers).await?;
    let session_id = principal.raw_id.clone();
    let user_id = principal.user_id;
    let admin = principal.is_admin();
    let sudo = principal.sudo_active();
    let vehicles = match vehicle_rows(app, user_id, admin).await {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(
                error = %crate::error::redact_secrets(&err.to_string()),
                "vehicle list failed"
            );
            Vec::new()
        }
    };
    Some(Page {
        session_id,
        vehicles,
        admin,
        sudo,
    })
}

pub(crate) async fn remember_vehicle(app: &AppState, session_id: &str, id: i64) {
    crate::identity::remember_vehicle(&app.inner.db, session_id, id).await;
}

async fn vehicle_rows(
    app: &AppState,
    user_id: i64,
    admin: bool,
) -> Result<Vec<VehicleRow>, sqlx::Error> {
    let see_all = admin
        && crate::settings::text_or(&app.inner.db, None, "ADMIN_SEES_ALL_TRIPS", "true").await
            != "false";
    if see_all {
        return sqlx::query_as(
            "SELECT v.id,
                    COALESCE(NULLIF(v.name, ''), 'Tesla ' || v.id::text) AS name,
                    v.account_id,
                    s.activity,
                    s.battery_level,
                    s.last_poll_at,
                    s.last_data_at,
                    s.last_error
             FROM vehicles v
             LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
             ORDER BY v.id",
        )
        .fetch_all(&app.inner.db)
        .await;
    }
    sqlx::query_as(
        "SELECT v.id,
                COALESCE(NULLIF(v.name, ''), 'Tesla ' || v.id::text) AS name,
                v.account_id,
                s.activity,
                s.battery_level,
                s.last_poll_at,
                s.last_data_at,
                s.last_error
         FROM vehicles v
         LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
         WHERE v.id IN (SELECT vehicle_id FROM vehicle_access WHERE user_id = $1)
         ORDER BY v.id",
    )
    .bind(user_id)
    .fetch_all(&app.inner.db)
    .await
}

/// Vehicles a console user may see, or `None` for all of them (admin with
/// `ADMIN_SEES_ALL_TRIPS`). Same rule as [`vehicle_rows`].
pub(super) async fn session_vehicle_ids(
    app: &AppState,
    user_id: i64,
    admin: bool,
) -> Result<Option<Vec<i64>>, crate::error::AppError> {
    let see_all = admin
        && crate::settings::text_or(&app.inner.db, None, "ADMIN_SEES_ALL_TRIPS", "true").await
            != "false";
    if see_all {
        return Ok(None);
    }
    crate::identity::accessible_vehicles(&app.inner.db, user_id)
        .await
        .map(Some)
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::super::router;
    use crate::app::{AppState, OauthDouble, test_state, test_state_oauth};

    async fn body_string(response: axum::response::Response) -> String {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    fn set_cookie(headers: &axum::http::HeaderMap, name: &str) -> String {
        headers
            .get_all(header::SET_COOKIE)
            .iter()
            .find_map(|value| {
                let text = value.to_str().ok()?;
                let pair = text.split(';').next()?;
                let (key, value) = pair.split_once('=')?;
                (key.trim() == name).then(|| value.trim().to_owned())
            })
            .unwrap_or_else(|| panic!("missing {name}"))
    }

    async fn lazy_app() -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://localhost/unused")
            .unwrap();
        test_state(pool).await
    }

    async fn get(app: &AppState, uri: &str, session: Option<&str>) -> axum::response::Response {
        let mut builder = Request::builder().uri(uri);
        if let Some(session) = session {
            builder = builder.header(header::COOKIE, format!("__Host-tl_session={session}"));
        }
        router(app.clone())
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    fn assert_unlogged(response: &axum::response::Response) {
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        assert_eq!(
            response.headers().get(header::REFERRER_POLICY).unwrap(),
            "no-referrer"
        );
    }

    async fn ready_session(app: &AppState, username: &str) -> String {
        if username != "admin" {
            sqlx::query(
                "INSERT INTO users (username, password_hash, role, must_change_password, totp_enabled)
                 SELECT $1, password_hash, 'user', false, false FROM users WHERE username = 'admin'",
            )
            .bind(username)
            .execute(&app.inner.db)
            .await
            .unwrap();
        }
        let login = get(app, "/api/v1/session", None).await;
        let csrf = set_cookie(login.headers(), "tl_csrf");
        let body = serde_json::json!({ "username": username, "password": "test-password" });
        let posted = router(app.clone())
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/session")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::COOKIE, format!("tl_csrf={csrf}"))
                    .header("x-csrf-token", &csrf)
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let posted_status = posted.status();
        let session_header = posted
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let session = set_cookie(posted.headers(), "__Host-tl_session");
        assert!(posted_status.is_success(), "{}", body_string(posted).await);
        let session_header = session_header.expect("session cookie");
        assert!(
            session_header.contains("SameSite=Strict"),
            "{session_header}"
        );
        sqlx::query(
            "UPDATE users SET must_change_password = false, totp_enabled = true WHERE username = $1",
        )
        .bind(username)
        .execute(&app.inner.db)
        .await
        .unwrap();
        session
    }

    async fn grant_sudo(app: &AppState, session: &str) {
        sqlx::query(
            "UPDATE sessions SET sudo_until = now() + interval '5 minutes' WHERE id_hash = $1",
        )
        .bind(super::sha256_hex(session))
        .execute(&app.inner.db)
        .await
        .unwrap();
    }

    /// Starts a Tesla sign-in as an admin in sudo mode.
    async fn start_oauth(app: &AppState, session: &str) -> String {
        grant_sudo(app, session).await;
        let response = get(app, "/auth/login", Some(session)).await;
        let status = response.status();
        let location = response
            .headers()
            .get(header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        assert!(status.is_redirection(), "{}", body_string(response).await);
        let location = location.expect("location");
        assert!(
            location.starts_with("https://auth.tesla.com/"),
            "{location}"
        );
        url::Url::parse(&location)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, value)| value.into_owned())
            .unwrap()
    }

    async fn oauth_app(
        prefix: &str,
    ) -> Option<(crate::test_util::TestDb, AppState, wiremock::MockServer)> {
        let db = crate::test_util::TestDb::migrated(prefix).await?;
        let server = wiremock::MockServer::start().await;
        let account_id: i64 = sqlx::query_scalar(
            "INSERT INTO tesla_accounts (label, kind) VALUES ('fleet', 'fleet') RETURNING id",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let token_endpoint = format!("{}/oauth2/v3/token", server.uri()).parse().unwrap();
        let app = test_state_oauth(
            db.pool.clone(),
            OauthDouble {
                token_endpoint,
                fleet_account_id: account_id,
            },
        )
        .await;
        Some((db, app, server))
    }

    #[tokio::test]
    async fn callback_without_cookie_returns_same_origin_hop() {
        let app = lazy_app().await;
        let state = "state-value";
        let response = get(
            &app,
            &format!("/auth/callback?code=code%3Cscript&state={state}&next=https://evil.example"),
            None,
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_unlogged(&response);
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(content_type.starts_with("text/html"), "{content_type}");
        let body = body_string(response).await;
        assert!(body.contains("http-equiv=\"refresh\""), "{body}");
        assert!(body.contains("/auth/callback/complete?"), "{body}");
        assert!(body.contains("state=state-value"), "{body}");
        assert!(
            body.contains("%3Cscript") || body.contains("%3cscript"),
            "{body}"
        );
        assert!(!body.contains("<script"), "{body}");
        assert!(!body.contains("https://evil.example"), "{body}");
        assert!(!body.contains("sign in to the logger first"), "{body}");
    }

    #[tokio::test]
    async fn completion_without_session_is_rejected_and_does_not_echo_secrets() {
        let app = lazy_app().await;
        let code = "super-secret-code";
        let state = "super-secret-state";
        let response = get(
            &app,
            &format!("/auth/callback/complete?code={code}&state={state}"),
            None,
        )
        .await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_unlogged(&response);
        let body = body_string(response).await;
        assert!(!body.contains(code), "{body}");
        assert!(!body.contains(state), "{body}");
    }

    #[tokio::test]
    async fn completion_with_unknown_state_is_rejected() {
        let Some(db) = crate::test_util::TestDb::migrated("oauth-unknown").await else {
            return;
        };
        let app = test_state(db.pool.clone()).await;
        let session = ready_session(&app, "admin").await;
        let code = "unused-code";
        let state = "missing-state-value";
        let response = get(
            &app,
            &format!("/auth/callback/complete?code={code}&state={state}"),
            Some(&session),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_unlogged(&response);
        let body = body_string(response).await;
        assert!(body.contains("unknown"), "{body}");
        assert!(!body.contains(code), "{body}");
        assert!(!body.contains(state), "{body}");
    }

    #[tokio::test]
    async fn completion_with_a_different_session_is_rejected() {
        let Some((_db, app, server)) = oauth_app("oauth-other").await else {
            return;
        };
        let owner = ready_session(&app, "admin").await;
        let other = ready_session(&app, "other").await;
        sqlx::query("UPDATE users SET role = 'admin' WHERE username = 'other'")
            .execute(&app.inner.db)
            .await
            .unwrap();
        grant_sudo(&app, &other).await;
        let state = start_oauth(&app, &owner).await;
        let code = "auth-code-value";
        let response = get(
            &app,
            &format!("/auth/callback/complete?code={code}&state={state}"),
            Some(&other),
        )
        .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_unlogged(&response);
        let body = body_string(response).await;
        assert!(!body.contains(code), "{body}");
        assert!(!body.contains(&state), "{body}");
        assert!(app.inner.pending.lock().await.contains_key(&state));
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn completion_happy_path_redirects_to_connection_once() {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, ResponseTemplate};

        let Some((_db, app, server)) = oauth_app("oauth-happy").await else {
            return;
        };
        Mock::given(method("POST"))
            .and(path("/oauth2/v3/token"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "access_token": "access-secret",
                "refresh_token": "refresh-secret",
                "token_type": "Bearer",
                "expires_in": 3600
            })))
            .mount(&server)
            .await;
        let session = ready_session(&app, "admin").await;
        let state = start_oauth(&app, &session).await;
        let code = "auth-code-value";
        let hop = get(
            &app,
            &format!("/auth/callback?code={code}&state={state}"),
            None,
        )
        .await;
        assert_eq!(hop.status(), StatusCode::OK);
        assert_unlogged(&hop);
        let hop_body = body_string(hop).await;
        assert!(hop_body.contains("/auth/callback/complete?"), "{hop_body}");
        assert!(app.inner.pending.lock().await.contains_key(&state));
        assert!(server.received_requests().await.unwrap().is_empty());

        let done = get(
            &app,
            &format!("/auth/callback/complete?code={code}&state={state}"),
            Some(&session),
        )
        .await;
        let done_status = done.status();
        let location = done
            .headers()
            .get(header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        assert_unlogged(&done);
        assert!(done_status.is_redirection(), "{}", body_string(done).await);
        assert_eq!(location.as_deref(), Some("/connection"));
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
        let stored: String =
            sqlx::query_scalar("SELECT status FROM tesla_accounts WHERE kind = 'fleet'")
                .fetch_one(&app.inner.db)
                .await
                .unwrap();
        assert_eq!(stored, "connected");

        let reused = get(
            &app,
            &format!("/auth/callback/complete?code={code}&state={state}"),
            Some(&session),
        )
        .await;
        assert_eq!(reused.status(), StatusCode::BAD_REQUEST);
        assert_unlogged(&reused);
        let body = body_string(reused).await;
        assert!(body.contains("unknown"), "{body}");
        assert!(!body.contains(code), "{body}");
        assert!(!body.contains(&state), "{body}");
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn completion_with_expired_state_is_rejected() {
        let Some((_db, app, server)) = oauth_app("oauth-expired").await else {
            return;
        };
        let session = ready_session(&app, "admin").await;
        let state = start_oauth(&app, &session).await;
        {
            let mut pending = app.inner.pending.lock().await;
            let entry = pending.get_mut(&state).expect("pending login");
            entry.created = Instant::now()
                .checked_sub(super::OAUTH_PENDING_TTL + Duration::from_secs(1))
                .expect("ttl");
        }
        let code = "auth-code-value";
        let response = get(
            &app,
            &format!("/auth/callback/complete?code={code}&state={state}"),
            Some(&session),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_unlogged(&response);
        let body = body_string(response).await;
        assert!(body.contains("expired"), "{body}");
        assert!(!body.contains(code), "{body}");
        assert!(!body.contains(&state), "{body}");
        assert!(server.received_requests().await.unwrap().is_empty());
        assert!(!app.inner.pending.lock().await.contains_key(&state));
    }

    #[tokio::test]
    async fn pending_oauth_logins_are_bounded() {
        let Some(db) = crate::test_util::TestDb::migrated("oauth-bound").await else {
            return;
        };
        let app = test_state(db.pool.clone()).await;
        let session = ready_session(&app, "admin").await;
        grant_sudo(&app, &session).await;
        let mut blocked_at = None;
        for n in 1..=40 {
            let response = get(&app, "/auth/login", Some(&session)).await;
            if response.status().is_redirection() {
                continue;
            }
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            let body = body_string(response).await;
            assert!(!body.contains("client_secret"), "{body}");
            blocked_at = Some(n);
            break;
        }
        assert_eq!(
            blocked_at,
            Some(33),
            "32 pending logins fit; the next is refused"
        );
        let expired = {
            let mut pending = app.inner.pending.lock().await;
            let state = pending.keys().next().expect("pending").clone();
            let entry = pending.get_mut(&state).expect("entry");
            entry.created = Instant::now()
                .checked_sub(super::OAUTH_PENDING_TTL + Duration::from_secs(1))
                .expect("ttl");
            state
        };
        let response = get(&app, "/auth/login", Some(&session)).await;
        assert!(response.status().is_redirection());
        assert!(!app.inner.pending.lock().await.contains_key(&expired));
    }

    #[tokio::test]
    async fn a_user_session_cannot_start_a_tesla_sign_in() {
        let Some(db) = crate::test_util::TestDb::migrated("oauth-user").await else {
            return;
        };
        let app = test_state(db.pool.clone()).await;
        ready_session(&app, "admin").await;
        let session = ready_session(&app, "household").await;
        grant_sudo(&app, &session).await;
        let response = get(&app, "/auth/login", Some(&session)).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(app.inner.pending.lock().await.is_empty());
    }

    #[tokio::test]
    async fn an_admin_without_sudo_is_sent_to_the_sudo_form() {
        let Some(db) = crate::test_util::TestDb::migrated("oauth-nosudo").await else {
            return;
        };
        let app = test_state(db.pool.clone()).await;
        let session = ready_session(&app, "admin").await;
        let response = get(&app, "/auth/login", Some(&session)).await;
        assert!(response.status().is_redirection());
        assert_eq!(
            response.headers().get(header::LOCATION).unwrap(),
            "/security#sudo"
        );
        assert!(app.inner.pending.lock().await.is_empty());
    }

    #[tokio::test]
    async fn completion_by_an_account_no_longer_admin_is_refused() {
        let Some((_db, app, server)) = oauth_app("oauth-demoted").await else {
            return;
        };
        let session = ready_session(&app, "admin").await;
        let state = start_oauth(&app, &session).await;
        sqlx::query("UPDATE users SET role = 'user' WHERE username = 'admin'")
            .execute(&app.inner.db)
            .await
            .unwrap();
        let response = get(
            &app,
            &format!("/auth/callback/complete?code=auth-code-value&state={state}"),
            Some(&session),
        )
        .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_unlogged(&response);
        assert!(server.received_requests().await.unwrap().is_empty());
    }
}
