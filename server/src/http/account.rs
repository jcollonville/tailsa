// SPDX-License-Identifier: AGPL-3.0-only

//! JSON versions of the console's sign-in, first sign-in and Security screens, for Tailsa.
//!
//! These routes sit outside `require_bearer`: signing in has no session yet, and the
//! first-sign-in steps run while the session still `needs_setup`. Each handler checks
//! what it needs itself. Every state-changing route needs the `X-CSRF-Token` header
//! (double submit of the `tl_csrf` cookie, from `GET /api/v1/session`);
//! `security_headers` has already rejected cross-origin writes. API tokens are never
//! accepted here. The rules and the functions called are the console's (`ui.rs`).

use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::{ApiError, cookie, ui, ui_session};
use crate::app::AppState;
use crate::crypto::{random_token, sha256_hex};
use crate::error::redact_secrets;
use crate::identity::{self, Principal};

#[allow(deprecated)] // `sudo` stays routed for one release.
pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/session", get(session_state).post(sign_in))
        .route("/api/v1/session/logout", post(sign_out))
        .route("/api/v1/security", get(security))
        .route("/api/v1/security/password", post(change_password))
        .route("/api/v1/security/totp", post(start_totp))
        .route("/api/v1/security/totp/confirm", post(confirm_totp))
        .route("/api/v1/security/sudo", post(sudo))
        .route("/api/v1/security/passkeys/start", post(passkey_start))
        .route("/api/v1/security/passkeys/finish", post(passkey_finish))
        .route(
            "/api/v1/security/devices/{family}/revoke",
            post(revoke_device),
        )
        .route(
            "/api/v1/security/sessions/{id}/revoke",
            post(revoke_session),
        )
        .route("/api/v1/security/tokens", post(create_token))
        .route("/api/v1/security/tokens/{id}/revoke", post(revoke_token))
        .route("/api/v1/security/users", post(create_user))
        .route("/api/v1/security/users/{id}", post(update_user))
        .route("/api/v1/security/users/{id}/delete", post(delete_user))
        .route("/api/v1/security/access", post(set_access))
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn csrf_header_ok(headers: &HeaderMap) -> bool {
    let echoed = headers
        .get("x-csrf-token")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    ui::csrf_ok(headers, echoed)
}

/// A signed-in session for a write: CSRF checked. `ready` refuses sessions that still
/// have to finish the first sign-in.
async fn writer(app: &AppState, headers: &HeaderMap, ready: bool) -> Result<Principal, ApiError> {
    if !csrf_header_ok(headers) {
        return Err(ApiError::Forbidden);
    }
    let principal = ui_session(app, headers)
        .await
        .ok_or(ApiError::Unauthorized)?;
    if ready && principal.needs_setup() {
        return Err(ApiError::Forbidden);
    }
    Ok(principal)
}

fn rejected(message: &str) -> ApiError {
    ApiError::Rejected(message.to_owned())
}

// ---------------------------------------------------------------------------
// Session

/// Who is signed in, what the first sign-in still needs, and the CSRF token.
#[derive(Serialize, ToSchema)]
pub(crate) struct SessionJson {
    pub signed_in: bool,
    /// Echo in `X-CSRF-Token` on every state-changing request.
    pub csrf: String,
    pub username: Option<String>,
    pub admin: bool,
    /// Deprecated: always false. Sudo mode is gone; the sensitive actions ask for the
    /// password in their own request (`current_password`).
    #[schema(deprecated)]
    pub sudo: bool,
    /// The password must be changed before anything else.
    pub must_change_password: bool,
    /// Two-factor authentication is set up.
    pub totp_enabled: bool,
    /// When false, the second factor is optional (server `TOTP_REQUIRED=false`).
    pub totp_required: bool,
    /// The first sign-in is not finished: only the security setup routes answer.
    pub needs_setup: bool,
}

#[utoipa::path(get, path = "/api/v1/session", tag = "account",
    responses((status = 200, body = SessionJson)))]
pub(crate) async fn session_state(State(app): State<AppState>, headers: HeaderMap) -> Response {
    let Ok(csrf) = ui::ensure_csrf(&app, &headers) else {
        return ApiError::Internal.into_response();
    };
    let principal = ui_session(&app, &headers).await;
    let body = match principal {
        Some(p) => SessionJson {
            signed_in: true,
            csrf: csrf.0,
            admin: p.is_admin(),
            sudo: false,
            must_change_password: p.must_change_password,
            totp_enabled: p.totp_enabled,
            totp_required: p.totp_required,
            needs_setup: p.needs_setup(),
            username: Some(p.username),
        },
        None => SessionJson {
            signed_in: false,
            csrf: csrf.0,
            username: None,
            admin: false,
            sudo: false,
            must_change_password: false,
            totp_enabled: false,
            totp_required: app.inner.config.totp_required,
            needs_setup: false,
        },
    };
    let mut response = no_store(Json(body).into_response());
    if let Some(cookie) = csrf.1 {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct SignInJson {
    #[serde(default)]
    pub username: String,
    pub password: String,
    /// Authenticator or recovery code when TOTP is on and `TOTP_REQUIRED` is true.
    #[serde(default)]
    pub totp: String,
    /// Remember this device (only after a full sign-in with a second factor).
    #[serde(default)]
    pub remember: bool,
}

#[utoipa::path(post, path = "/api/v1/session", tag = "account", request_body = SignInJson,
    responses(
        (status = 200, body = SessionJson, description = "Signed in; the session cookie is set"),
        (status = 401, body = super::ErrorBody, description = "Wrong user name, password or code"),
        (status = 403, body = super::ErrorBody, description = "CSRF token missing, or address not allowed"),
        (status = 429, body = super::ErrorBody, description = "Too many failures; retry later")
    ))]
pub(crate) async fn sign_in(
    State(app): State<AppState>,
    peer: Option<axum::Extension<super::forwarded::PeerAddr>>,
    headers: HeaderMap,
    Json(form): Json<SignInJson>,
) -> Response {
    if !csrf_header_ok(&headers) {
        return ApiError::Forbidden.into_response();
    }
    if app.inner.config.auth_mode == "proxy" {
        let ip = peer.map_or_else(
            || identity::client_ip(&headers),
            |axum::Extension(super::forwarded::PeerAddr(addr))| addr.to_string(),
        );
        if !crate::system::proxy_ip_allowed(&app.inner.config.proxy_allowlist, &ip) {
            return ApiError::Forbidden.into_response();
        }
    }
    if form.password.len() > 1024 || form.username.len() > 128 || form.totp.len() > 64 {
        return ApiError::BadRequest("field too long").into_response();
    }
    let ip = identity::client_ip(&headers);
    let issued = match identity::login(&app, &form.username, &form.password, &form.totp, &ip).await
    {
        Ok(identity::LoginResult::Session(issued)) => issued,
        Ok(identity::LoginResult::Rejected) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "invalid credentials or code" })),
            )
                .into_response();
        }
        Ok(identity::LoginResult::Locked) => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({ "error": "too many attempts" })),
            )
                .into_response();
        }
        Err(err) => {
            tracing::warn!(error = %redact_secrets(&err.to_string()), "login failed");
            return ApiError::Internal.into_response();
        }
    };
    let Ok(Some(principal)) =
        identity::load_session(&app.inner.db, &issued.id, app.inner.config.totp_required).await
    else {
        return ApiError::Internal.into_response();
    };
    let csrf = cookie(&headers, "tl_csrf").unwrap_or_default().to_owned();
    let body = SessionJson {
        signed_in: true,
        csrf,
        admin: principal.is_admin(),
        sudo: false,
        must_change_password: principal.must_change_password,
        totp_enabled: principal.totp_enabled,
        totp_required: principal.totp_required,
        needs_setup: principal.needs_setup(),
        username: Some(principal.username),
    };
    let mut response = no_store(Json(body).into_response());
    match HeaderValue::from_str(&identity::session_cookie(&issued.id)) {
        Ok(value) => {
            response.headers_mut().insert(header::SET_COOKIE, value);
        }
        Err(_) => return ApiError::Internal.into_response(),
    }
    if form.remember && issued.two_factor {
        ui::remember_device(&app, &headers, &issued, &ip, &mut response).await;
    }
    response
}

#[utoipa::path(post, path = "/api/v1/session/logout", tag = "account",
    responses((status = 204, description = "Signed out; cookies cleared")))]
pub(crate) async fn sign_out(State(app): State<AppState>, headers: HeaderMap) -> Response {
    if !csrf_header_ok(&headers) {
        return ApiError::Forbidden.into_response();
    }
    if let Some(principal) = ui_session(&app, &headers).await {
        let hash = sha256_hex(&principal.raw_id);
        let _ = identity::revoke_session(&app.inner.db, principal.user_id, &hash).await;
        let _ = crate::devices::revoke_for_session(&app.inner.db, &hash).await;
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_static(identity::clear_session_cookie()),
    );
    if let Ok(clear) = HeaderValue::from_str(&crate::devices::clear_cookie()) {
        response.headers_mut().append(header::SET_COOKIE, clear);
    }
    response
}

// ---------------------------------------------------------------------------
// Security overview

#[derive(Serialize, ToSchema)]
pub(crate) struct DeviceJson {
    pub family_id: String,
    pub label: String,
    pub last_used: chrono::DateTime<chrono::Utc>,
    pub expires: chrono::DateTime<chrono::Utc>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct SessionLineJson {
    /// Pass to `/api/v1/security/sessions/{id}/revoke`.
    pub id: String,
    pub username: String,
    pub last_seen: chrono::DateTime<chrono::Utc>,
    /// This browser's own session.
    pub current: bool,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct TokenJson {
    pub id: i64,
    pub name: String,
    pub scopes: Vec<String>,
    pub active: bool,
    pub expires_at: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct UserJson {
    pub id: i64,
    pub username: String,
    pub role: String,
    /// Two-factor authentication is set up.
    pub totp_enabled: bool,
    /// The user must pick a new password at the next sign-in.
    pub must_change_password: bool,
    /// The signed-in admin's own account.
    pub current: bool,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct AccessJson {
    pub user_id: i64,
    pub username: String,
    pub vehicle_id: i64,
    pub vehicle: String,
    pub role: String,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct AuditJson {
    pub at: chrono::DateTime<chrono::Utc>,
    pub action: String,
    pub outcome: String,
}

/// The Security screen. Lists other than `devices` are filled for admins only.
#[derive(Serialize, ToSchema)]
pub(crate) struct SecurityJson {
    pub username: String,
    pub admin: bool,
    /// Deprecated: always false. Sudo mode is gone; the sensitive actions ask for the
    /// password in their own request (`current_password`).
    #[schema(deprecated)]
    pub sudo: bool,
    pub totp_enabled: bool,
    /// This user's remembered devices.
    pub devices: Vec<DeviceJson>,
    pub sessions: Vec<SessionLineJson>,
    pub tokens: Vec<TokenJson>,
    pub users: Vec<UserJson>,
    pub access: Vec<AccessJson>,
    pub audit: Vec<AuditJson>,
}

#[utoipa::path(get, path = "/api/v1/security", tag = "account", security(("session" = [])),
    responses((status = 200, body = SecurityJson), (status = 401, body = super::ErrorBody)))]
pub(crate) async fn security(State(app): State<AppState>, headers: HeaderMap) -> Response {
    let Some(p) = ui_session(&app, &headers).await else {
        return ApiError::Unauthorized.into_response();
    };
    if p.needs_setup() {
        return ApiError::Forbidden.into_response();
    }
    match security_body(&app, &p).await {
        Ok(body) => no_store(Json(body).into_response()),
        Err(err) => {
            tracing::warn!(error = %redact_secrets(&err.to_string()), "security overview failed");
            ApiError::Internal.into_response()
        }
    }
}

async fn security_body(app: &AppState, p: &Principal) -> Result<SecurityJson, sqlx::Error> {
    let pool = &app.inner.db;
    let devices = crate::devices::list(pool, p.user_id)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|d| DeviceJson {
            family_id: d.family_id,
            // Empty when the browser sent no user agent; the app words it.
            label: d.label,
            last_used: d.last_used,
            expires: d.expires,
        })
        .collect();
    let mut body = SecurityJson {
        username: p.username.clone(),
        admin: p.is_admin(),
        sudo: false,
        totp_enabled: p.totp_enabled,
        devices,
        sessions: Vec::new(),
        tokens: Vec::new(),
        users: Vec::new(),
        access: Vec::new(),
        audit: Vec::new(),
    };
    if !p.is_admin() {
        return Ok(body);
    }
    let own = sha256_hex(&p.raw_id);
    body.sessions = sqlx::query_as::<_, (String, String, chrono::DateTime<chrono::Utc>)>(
        "SELECT s.id_hash, u.username, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.revoked_at IS NULL AND s.expires_at > now() ORDER BY s.last_seen_at DESC LIMIT 50",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(id, username, last_seen)| SessionLineJson { current: id == own, id, username, last_seen })
    .collect();
    body.tokens = sqlx::query_as::<
        _,
        (
            i64,
            String,
            Vec<String>,
            Option<chrono::DateTime<chrono::Utc>>,
            Option<chrono::DateTime<chrono::Utc>>,
        ),
    >(
        "SELECT id, name, scopes, revoked_at, expires_at FROM api_tokens ORDER BY id DESC LIMIT 50",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(id, name, scopes, revoked, expires_at)| TokenJson {
        id,
        name,
        scopes,
        active: revoked.is_none() && expires_at.is_none_or(|at| at > chrono::Utc::now()),
        expires_at,
    })
    .collect();
    body.users = sqlx::query_as::<_, (i64, String, String, bool, bool)>(
        "SELECT id, username, role, totp_enabled, must_change_password FROM users ORDER BY username",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(id, username, role, totp_enabled, must_change_password)| UserJson {
        current: id == p.user_id,
        id,
        username,
        role,
        totp_enabled,
        must_change_password,
    })
    .collect();
    body.access = sqlx::query_as::<_, (i64, String, i64, String, String)>(
        "SELECT u.id, u.username, v.id, COALESCE(v.name, v.id::text), a.role
         FROM vehicle_access a JOIN users u ON u.id = a.user_id JOIN vehicles v ON v.id = a.vehicle_id
         ORDER BY u.username, v.id",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(user_id, username, vehicle_id, vehicle, role)| AccessJson { user_id, username, vehicle_id, vehicle, role })
    .collect();
    body.audit = sqlx::query_as::<_, (chrono::DateTime<chrono::Utc>, String, String)>(
        "SELECT at, action, outcome FROM audit_log ORDER BY id DESC LIMIT 40",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(at, action, outcome)| AuditJson {
        at,
        action,
        outcome,
    })
    .collect();
    Ok(body)
}

// ---------------------------------------------------------------------------
// Password, two-factor setup

#[derive(Deserialize, ToSchema)]
pub(crate) struct PasswordJson {
    pub current: String,
    pub password: String,
    pub confirm: String,
}

#[utoipa::path(post, path = "/api/v1/security/password", tag = "account", request_body = PasswordJson,
    security(("session" = [])),
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn change_password(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<PasswordJson>,
) -> Result<StatusCode, ApiError> {
    let p = writer(&app, &headers, false).await?;
    let problem = if form.password != form.confirm {
        Some("passwords do not match")
    } else if form.password.chars().count() < 12 {
        Some("password must have at least 12 characters")
    } else if form.password.len() > 1024 {
        Some("password is too long")
    } else {
        None
    };
    if let Some(message) = problem {
        identity::audit(
            &app.inner.db,
            Some(p.user_id),
            "password.change",
            "failure",
            r#"{"reason":"rejected"}"#,
        )
        .await;
        return Err(rejected(message));
    }
    let matches = identity::password_matches(&app.inner.db, p.user_id, &form.current)
        .await
        .unwrap_or(false);
    if !matches {
        identity::audit(
            &app.inner.db,
            Some(p.user_id),
            "password.change",
            "failure",
            r#"{"reason":"current"}"#,
        )
        .await;
        return Err(rejected("current password is incorrect"));
    }
    identity::change_password(&app.inner.db, p.user_id, &form.password, &p.raw_id)
        .await
        .map_err(|err| rejected(&err.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema, Default)]
pub(crate) struct TotpStartJson {
    /// Draw a new secret even if one is pending (or to replace the current one).
    #[serde(default)]
    pub reset: bool,
    /// Your password, required to replace a second factor that is already on.
    #[serde(default)]
    pub current_password: Option<String>,
}

/// A pending authenticator secret, to scan or type, then confirm with a code.
#[derive(Serialize, ToSchema)]
pub(crate) struct TotpSecretJson {
    pub secret: String,
    /// The secret in groups of four, easier to type.
    pub grouped: String,
    pub otpauth_uri: String,
    /// QR code of `otpauth_uri`, as an SVG document.
    pub qr_svg: String,
}

#[utoipa::path(post, path = "/api/v1/security/totp", tag = "account", request_body = TotpStartJson,
    security(("session" = [])),
    responses((status = 200, body = TotpSecretJson), (status = 409, body = super::ErrorBody, description = "Change the password first"),
        (status = 422, body = super::ErrorBody, description = "Already on, or the password is missing or wrong"),
        (status = 429, body = super::ErrorBody, description = "Too many wrong passwords; retry later")))]
pub(crate) async fn start_totp(
    State(app): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<TotpStartJson>>,
) -> Result<Response, ApiError> {
    let p = writer(&app, &headers, false).await?;
    if p.must_change_password {
        return Err(rejected("change the password first"));
    }
    let form = body.map(|Json(form)| form).unwrap_or_default();
    let reset = form.reset;
    if p.totp_enabled {
        if !reset {
            return Err(rejected(
                "two-factor authentication is already on; confirm your password to replace it",
            ));
        }
        super::confirm_password(
            &app,
            &headers,
            p.user_id,
            form.current_password.as_deref(),
            "totp.replace",
        )
        .await?;
    }
    let secret = identity::ensure_pending_totp(&app, &p.raw_id, p.user_id, reset)
        .await
        .map_err(|_| ApiError::Internal)?;
    let otpauth_uri = identity::otpauth_uri(&p.username, &secret);
    let body = TotpSecretJson {
        grouped: identity::grouped_secret(&secret),
        qr_svg: crate::qr::svg(&otpauth_uri).unwrap_or_default(),
        otpauth_uri,
        secret,
    };
    Ok(no_store(Json(body).into_response()))
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct CodeJson {
    pub code: String,
}

/// Shown once: each code signs in once in place of the authenticator.
#[derive(Serialize, ToSchema)]
pub(crate) struct RecoveryCodesJson {
    pub recovery_codes: Vec<String>,
}

#[utoipa::path(post, path = "/api/v1/security/totp/confirm", tag = "account", request_body = CodeJson,
    security(("session" = [])),
    responses((status = 200, body = RecoveryCodesJson), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn confirm_totp(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<CodeJson>,
) -> Result<Response, ApiError> {
    let p = writer(&app, &headers, false).await?;
    if form.code.len() > 32 {
        return Err(ApiError::BadRequest("code too long"));
    }
    match identity::confirm_totp(&app, &p.raw_id, p.user_id, &form.code).await {
        Ok(identity::TotpConfirm::Accepted(recovery_codes)) => Ok(no_store(
            Json(RecoveryCodesJson { recovery_codes }).into_response(),
        )),
        Ok(identity::TotpConfirm::Rejected) => Err(rejected("incorrect code")),
        Ok(identity::TotpConfirm::Expired) | Err(_) => Err(rejected("the secret has expired")),
    }
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct SudoJson {
    /// Accepted and ignored.
    #[allow(dead_code)]
    pub password: String,
}

/// Deprecated: sudo mode is gone. Kept for one release so an older app gets a 204;
/// it checks nothing and grants nothing.
#[utoipa::path(post, path = "/api/v1/security/sudo", tag = "account", request_body = SudoJson,
    security(("session" = [])),
    responses((status = 204, description = "Accepted and ignored")))]
#[deprecated = "sudo mode is gone: sensitive actions take `current_password`"]
pub(crate) async fn sudo(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(_form): Json<SudoJson>,
) -> Result<StatusCode, ApiError> {
    writer(&app, &headers, true).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Passkeys, devices, sessions

#[utoipa::path(post, path = "/api/v1/security/passkeys/start", tag = "account", security(("session" = [])),
    responses((status = 200, description = "WebAuthn creation options (pass to navigator.credentials.create)")))]
pub(crate) async fn passkey_start(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let p = writer(&app, &headers, true).await?;
    crate::passkeys::start_registration(&app.inner.db, &app.inner.config, p.user_id, &p.username)
        .await
        .map(|body| no_store(Json(body).into_response()))
        .map_err(|err| rejected(&err.to_string()))
}

#[utoipa::path(post, path = "/api/v1/security/passkeys/finish", tag = "account", security(("session" = [])),
    request_body(content = Object, description = "The PublicKeyCredential from the browser, as JSON"),
    responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn passkey_finish(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Result<StatusCode, ApiError> {
    let p = writer(&app, &headers, true).await?;
    crate::passkeys::finish_registration(&app.inner.db, &app.inner.config, p.user_id, &body)
        .await
        .map(|()| StatusCode::NO_CONTENT)
        .map_err(|err| rejected(&err.to_string()))
}

#[utoipa::path(post, path = "/api/v1/security/devices/{family}/revoke", tag = "account", security(("session" = [])),
    params(("family" = String, Path)), responses((status = 204), (status = 404, body = super::ErrorBody)))]
pub(crate) async fn revoke_device(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(family): Path<String>,
) -> Result<StatusCode, ApiError> {
    let p = writer(&app, &headers, true).await?;
    if !crate::devices::is_family_id(&family) {
        return Err(ApiError::NotFound);
    }
    match crate::devices::revoke_family(&app.inner.db, p.user_id, &family).await {
        Ok(true) => Ok(StatusCode::NO_CONTENT),
        Ok(false) => Err(ApiError::NotFound),
        Err(_) => Err(ApiError::Internal),
    }
}

#[utoipa::path(post, path = "/api/v1/security/sessions/{id}/revoke", tag = "account", security(("session" = [])),
    params(("id" = String, Path)), responses((status = 204), (status = 403, body = super::ErrorBody)))]
pub(crate) async fn revoke_session(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let p = writer(&app, &headers, true).await?;
    if !p.is_admin() {
        return Err(ApiError::Forbidden);
    }
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::NotFound);
    }
    identity::revoke_session(&app.inner.db, p.user_id, &id)
        .await
        .map(|()| StatusCode::NO_CONTENT)
        .map_err(|_| ApiError::Internal)
}

// ---------------------------------------------------------------------------
// Admin: API tokens, users, vehicle access. A few actions also take the password again.

async fn admin_writer(app: &AppState, headers: &HeaderMap) -> Result<Principal, ApiError> {
    let p = writer(app, headers, true).await?;
    if !p.is_admin() {
        return Err(ApiError::Forbidden);
    }
    Ok(p)
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct NewTokenJson {
    pub name: String,
    /// Among `read`, `read:live`, `write`, `admin`. Empty: `read` and `read:live`.
    #[serde(default)]
    pub scopes: Vec<String>,
    /// Limit to these vehicles. Empty: all the vehicles the token's user sees.
    #[serde(default)]
    pub vehicle_ids: Vec<i64>,
    #[serde(default)]
    pub expires_days: Option<i64>,
    /// Your password, required when `scopes` contains `admin`.
    #[serde(default)]
    pub current_password: Option<String>,
}

/// The new token, shown once.
#[derive(Serialize, ToSchema)]
pub(crate) struct NewTokenSecretJson {
    pub token: String,
}

#[utoipa::path(post, path = "/api/v1/security/tokens", tag = "account", request_body = NewTokenJson,
    security(("session" = [])),
    responses((status = 200, body = NewTokenSecretJson), (status = 403, body = super::ErrorBody, description = "Admins only"),
        (status = 422, body = super::ErrorBody, description = "Invalid, or the password is missing or wrong for an `admin` token"),
        (status = 429, body = super::ErrorBody, description = "Too many wrong passwords; retry later")))]
pub(crate) async fn create_token(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<NewTokenJson>,
) -> Result<Response, ApiError> {
    let p = admin_writer(&app, &headers).await?;
    let name = form.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(rejected("token name is required (80 characters at most)"));
    }
    let mut scopes: Vec<String> = Vec::new();
    for scope in &form.scopes {
        if !matches!(scope.as_str(), "read" | "read:live" | "write" | "admin") {
            return Err(rejected("unknown scope"));
        }
        if !scopes.contains(scope) {
            scopes.push(scope.clone());
        }
    }
    if scopes.is_empty() {
        scopes = vec!["read".to_owned(), "read:live".to_owned()];
    }
    if scopes.iter().any(|scope| scope == "admin") {
        super::confirm_password(
            &app,
            &headers,
            p.user_id,
            form.current_password.as_deref(),
            "token.create.admin",
        )
        .await?;
    }
    let vehicle_ids = (!form.vehicle_ids.is_empty()).then_some(form.vehicle_ids.clone());
    let expires_days = form.expires_days.filter(|days| (1..=3650).contains(days));
    let token = format!("tl_{}", random_token().map_err(|_| ApiError::Internal)?);
    sqlx::query(
        "INSERT INTO api_tokens (name, token_hash, user_id, scopes, expires_at, vehicle_ids)
         VALUES ($1, $2, $3, $4, CASE WHEN $5::bigint IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END, $6)",
    )
    .bind(name)
    .bind(sha256_hex(&token))
    .bind(p.user_id)
    .bind(&scopes)
    .bind(expires_days)
    .bind(vehicle_ids.as_deref())
    .execute(&app.inner.db)
    .await
    .map_err(|err| {
        tracing::warn!(error = %redact_secrets(&err.to_string()), "could not store api token");
        ApiError::Internal
    })?;
    identity::audit(&app.inner.db, Some(p.user_id), "token.create", "ok", "{}").await;
    Ok(no_store(Json(NewTokenSecretJson { token }).into_response()))
}

#[utoipa::path(post, path = "/api/v1/security/tokens/{id}/revoke", tag = "account", security(("session" = [])),
    params(("id" = i64, Path)), responses((status = 204), (status = 403, body = super::ErrorBody)))]
pub(crate) async fn revoke_token(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    let p = admin_writer(&app, &headers).await?;
    sqlx::query("UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL")
        .bind(id)
        .execute(&app.inner.db)
        .await
        .map_err(|_| ApiError::Internal)?;
    identity::audit(
        &app.inner.db,
        Some(p.user_id),
        "token.revoke",
        "ok",
        &serde_json::json!({ "id": id }).to_string(),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct NewUserJson {
    pub username: String,
    /// At least 12 characters; the user changes it at first sign-in.
    pub password: String,
    /// `admin` or `user`.
    pub role: String,
}

#[utoipa::path(post, path = "/api/v1/security/users", tag = "account", request_body = NewUserJson,
    security(("session" = [])), responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn create_user(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<NewUserJson>,
) -> Result<StatusCode, ApiError> {
    let p = admin_writer(&app, &headers).await?;
    if form.password.chars().count() < 12 {
        return Err(rejected("password must have at least 12 characters"));
    }
    let username = form.username.trim();
    if username.is_empty() || username.chars().count() > 64 {
        return Err(rejected("user name is required (64 characters at most)"));
    }
    identity::create_user(
        &app.inner.db,
        p.user_id,
        username,
        &form.password,
        &form.role,
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
    .map_err(|err| rejected(&err.to_string()))
}

/// Fields left out are not changed.
#[derive(Deserialize, ToSchema)]
pub(crate) struct UserChangeJson {
    /// `admin` or `user`. Refused for your own account and for the last admin.
    #[serde(default)]
    pub role: Option<String>,
    /// New temporary password (12 characters or more); the user changes it at the next sign-in
    /// and is signed out everywhere.
    #[serde(default)]
    pub password: Option<String>,
    /// Turn off two-factor authentication: the user sets it up again at the next sign-in.
    #[serde(default)]
    pub reset_totp: bool,
    /// Your password, required with `password` or `reset_totp`.
    #[serde(default)]
    pub current_password: Option<String>,
}

/// Your password, typed again for a sensitive action.
#[derive(Deserialize, ToSchema, Default)]
pub(crate) struct PasswordConfirmJson {
    #[serde(default)]
    pub current_password: Option<String>,
}

#[utoipa::path(post, path = "/api/v1/security/users/{id}", tag = "account", request_body = UserChangeJson,
    params(("id" = i64, Path)), security(("session" = [])),
    responses((status = 204), (status = 403, body = super::ErrorBody, description = "Admins only"),
        (status = 422, body = super::ErrorBody, description = "Refused, or the password is missing or wrong for a reset"),
        (status = 429, body = super::ErrorBody, description = "Too many wrong passwords; retry later")))]
pub(crate) async fn update_user(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(form): Json<UserChangeJson>,
) -> Result<StatusCode, ApiError> {
    let p = admin_writer(&app, &headers).await?;
    if form.password.is_some() || form.reset_totp {
        super::confirm_password(
            &app,
            &headers,
            p.user_id,
            form.current_password.as_deref(),
            "user.reset",
        )
        .await?;
    }
    let change = identity::UserChange {
        role: form.role.as_deref(),
        password: form.password.as_deref(),
        reset_totp: form.reset_totp,
    };
    identity::update_user(&app.inner.db, p.user_id, id, &change)
        .await
        .map(|()| StatusCode::NO_CONTENT)
        .map_err(|err| rejected(&err.to_string()))
}

#[utoipa::path(post, path = "/api/v1/security/users/{id}/delete", tag = "account",
    params(("id" = i64, Path)), request_body = PasswordConfirmJson, security(("session" = [])),
    responses((status = 204), (status = 403, body = super::ErrorBody, description = "Admins only"),
        (status = 422, body = super::ErrorBody, description = "Password missing or wrong, or refused"),
        (status = 429, body = super::ErrorBody, description = "Too many wrong passwords; retry later")))]
pub(crate) async fn delete_user(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    body: Option<Json<PasswordConfirmJson>>,
) -> Result<StatusCode, ApiError> {
    let p = admin_writer(&app, &headers).await?;
    let form = body.map(|Json(form)| form).unwrap_or_default();
    super::confirm_password(
        &app,
        &headers,
        p.user_id,
        form.current_password.as_deref(),
        "user.delete",
    )
    .await?;
    identity::delete_user(&app.inner.db, p.user_id, id)
        .await
        .map(|()| StatusCode::NO_CONTENT)
        .map_err(|err| rejected(&err.to_string()))
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct AccessChangeJson {
    pub user_id: i64,
    pub vehicle_id: i64,
    /// `owner`, `viewer`, or null to remove the access.
    pub role: Option<String>,
}

#[utoipa::path(post, path = "/api/v1/security/access", tag = "account", request_body = AccessChangeJson,
    security(("session" = [])), responses((status = 204), (status = 422, body = super::ErrorBody)))]
pub(crate) async fn set_access(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<AccessChangeJson>,
) -> Result<StatusCode, ApiError> {
    let p = admin_writer(&app, &headers).await?;
    identity::set_vehicle_access(
        &app.inner.db,
        p.user_id,
        form.user_id,
        form.vehicle_id,
        form.role.as_deref(),
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
    .map_err(|err| rejected(&err.to_string()))
}
