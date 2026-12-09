// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Local users, sessions, TOTP, and the audit log.
//!
//! Session ids are stored as SHA-256 hashes. TOTP secrets are AES-GCM ciphertext.
//! The audit log is insert-only from this module.

use std::fmt::Write;
use std::time::{SystemTime, UNIX_EPOCH};

use tesla_auth::ExposeSecret;

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use axum::http::{HeaderMap, Method, header};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use hmac::{Hmac, Mac};
use sha1::Sha1;
use sqlx::PgPool;

use crate::app::AppState;
use crate::config::Config;
use crate::crypto::{self, sha256_hex};
use crate::error::AppError;

// Name kept on purpose: renaming it would sign every browser out.
pub(crate) const SESSION_COOKIE: &str = "__Host-tl_session";
const IDLE: ChronoDuration = ChronoDuration::minutes(30);
const ABSOLUTE_SECS: i64 = 12 * 60 * 60;
pub(crate) struct Principal {
    pub raw_id: String,
    pub user_id: i64,
    pub username: String,
    pub role: String,
    pub must_change_password: bool,
    pub totp_enabled: bool,
    /// From `TOTP_REQUIRED`. When false, setup ignores missing TOTP.
    pub totp_required: bool,
    pub last_vehicle: Option<i64>,
}

impl Principal {
    pub(crate) fn is_admin(&self) -> bool {
        self.role == "admin"
    }

    pub(crate) fn needs_setup(&self) -> bool {
        self.must_change_password || (self.totp_required && !self.totp_enabled)
    }
}

pub(crate) struct IssuedSession {
    pub id: String,
    pub user_id: i64,
    /// The sign-in checked the password and a second factor on a finished
    /// setup, so the device may be remembered (`crate::devices`).
    pub two_factor: bool,
}

pub(crate) enum LoginResult {
    Session(IssuedSession),
    Rejected,
    Locked,
}

struct UserRow {
    id: i64,
    password_hash: String,
    totp_secret: Option<Vec<u8>>,
    totp_enabled: bool,
}

pub(crate) async fn bootstrap(pool: &PgPool, config: &Config) -> Result<(), AppError> {
    let count: (i64,) = sqlx::query_as("SELECT count(*) FROM users")
        .fetch_one(pool)
        .await?;
    if count.0 > 0 {
        return Ok(());
    }
    if config.ui_password.expose_secret().trim().is_empty() {
        return Err(AppError::message(
            "no account yet: finish the setup wizard or set TAILSA_ADMIN_PASSWORD",
        ));
    }
    let hash = hash_password(config.ui_password.expose_secret())?;
    let id: (i64,) = sqlx::query_as(
        "INSERT INTO users (username, password_hash, role, must_change_password)
         VALUES ('admin', $1, 'admin', true)
         RETURNING id",
    )
    .bind(hash)
    .fetch_one(pool)
    .await?;
    sqlx::query(
        "INSERT INTO vehicle_access (user_id, vehicle_id, role)
         SELECT $1, id, 'owner' FROM vehicles
         ON CONFLICT DO NOTHING",
    )
    .bind(id.0)
    .execute(pool)
    .await?;
    sqlx::query("UPDATE api_tokens SET user_id = $1 WHERE user_id IS NULL")
        .bind(id.0)
        .execute(pool)
        .await?;
    audit(pool, Some(id.0), "bootstrap", "ok", "{}").await;
    Ok(())
}

/// Creates the first admin from the setup wizard. Does nothing once any user exists.
/// Returns true when the account was created.
pub(crate) async fn create_first_admin(
    pool: &PgPool,
    username: &str,
    password: &str,
) -> Result<bool, AppError> {
    let hash = hash_password(password)?;
    let mut tx = pool.begin().await?;
    sqlx::query("LOCK TABLE users IN EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM users")
        .fetch_one(&mut *tx)
        .await?;
    if count > 0 {
        return Ok(false);
    }
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO users (username, password_hash, role, must_change_password)
         VALUES ($1, $2, 'admin', false)
         RETURNING id",
    )
    .bind(username)
    .bind(hash)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO vehicle_access (user_id, vehicle_id, role)
         SELECT $1, id, 'owner' FROM vehicles
         ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE api_tokens SET user_id = $1 WHERE user_id IS NULL")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    audit(pool, Some(id), "setup.admin", "ok", "{}").await;
    Ok(true)
}

pub(crate) async fn login(
    app: &AppState,
    username: &str,
    password: &str,
    totp: &str,
    ip: &str,
) -> Result<LoginResult, AppError> {
    bootstrap(&app.inner.db, &app.inner.config).await?;
    let account = if username.trim().is_empty() {
        "admin"
    } else {
        username.trim()
    };
    let ip_key = format!("ip:{ip}");
    let user_key = format!("acct:{account}");
    if throttle_blocked(&app.inner.db, &ip_key).await?
        || throttle_blocked(&app.inner.db, &user_key).await?
    {
        audit(
            &app.inner.db,
            None,
            "login",
            "locked",
            &serde_json::json!({ "account": account }).to_string(),
        )
        .await;
        return Ok(LoginResult::Locked);
    }
    let row = sqlx::query_as::<_, (i64, String, Option<Vec<u8>>, bool, bool)>(
        "SELECT id, password_hash, totp_secret, totp_enabled, must_change_password
         FROM users WHERE username = $1",
    )
    .bind(account)
    .fetch_optional(&app.inner.db)
    .await?;
    let Some((id, password_hash, totp_secret, totp_enabled, must_change_password)) = row else {
        // Spend the same argon2 cost as a real user so timing does not leak
        // whether the username exists.
        let _ = verify_password(dummy_password_hash(), password);
        throttle_fail(&app.inner.db, &ip_key, Lockout::Hard).await?;
        throttle_fail(&app.inner.db, &user_key, Lockout::Soft).await?;
        audit(&app.inner.db, None, "login", "failure", "{}").await;
        return Ok(LoginResult::Rejected);
    };
    let user = UserRow {
        id,
        password_hash,
        totp_secret,
        totp_enabled,
    };
    if !verify_password(&user.password_hash, password) {
        throttle_fail(&app.inner.db, &ip_key, Lockout::Hard).await?;
        throttle_fail(&app.inner.db, &user_key, Lockout::Soft).await?;
        audit(&app.inner.db, Some(user.id), "login", "failure", "{}").await;
        return Ok(LoginResult::Rejected);
    }
    let totp_required = app.inner.config.totp_required;
    if totp_required
        && user.totp_enabled
        && !second_factor(&app.inner.db, &user, totp, &app.inner.config).await?
    {
        throttle_fail(&app.inner.db, &ip_key, Lockout::Hard).await?;
        throttle_fail(&app.inner.db, &user_key, Lockout::Soft).await?;
        audit(&app.inner.db, Some(user.id), "2fa", "failure", "{}").await;
        return Ok(LoginResult::Rejected);
    }
    throttle_clear(&app.inner.db, &ip_key).await?;
    throttle_clear(&app.inner.db, &user_key).await?;
    let mut issued = insert_session(&app.inner.db, user.id, ip).await?;
    issued.two_factor = !must_change_password && (!totp_required || user.totp_enabled);
    audit(&app.inner.db, Some(user.id), "login", "ok", "{}").await;
    Ok(LoginResult::Session(issued))
}

pub(crate) async fn load_session(
    pool: &PgPool,
    raw_id: &str,
    totp_required: bool,
) -> Result<Option<Principal>, AppError> {
    if raw_id.is_empty() {
        return Ok(None);
    }
    let hash = sha256_hex(raw_id);
    let row = sqlx::query_as::<_, SessionRow>(
        "SELECT s.user_id, u.username, u.role, u.must_change_password, u.totp_enabled,
                s.last_vehicle_id, s.last_seen_at, s.expires_at, s.revoked_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id_hash = $1",
    )
    .bind(&hash)
    .fetch_optional(pool)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let now = Utc::now();
    if row.revoked_at.is_some() || row.expires_at <= now || row.last_seen_at + IDLE <= now {
        sqlx::query(
            "UPDATE sessions SET revoked_at = now() WHERE id_hash = $1 AND revoked_at IS NULL",
        )
        .bind(&hash)
        .execute(pool)
        .await?;
        return Ok(None);
    }
    sqlx::query("UPDATE sessions SET last_seen_at = now() WHERE id_hash = $1")
        .bind(&hash)
        .execute(pool)
        .await?;
    Ok(Some(Principal {
        raw_id: raw_id.to_owned(),
        user_id: row.user_id,
        username: row.username,
        role: row.role,
        must_change_password: row.must_change_password,
        totp_enabled: row.totp_enabled,
        totp_required,
        last_vehicle: row.last_vehicle_id,
    }))
}

#[derive(sqlx::FromRow)]
struct SessionRow {
    user_id: i64,
    username: String,
    role: String,
    must_change_password: bool,
    totp_enabled: bool,
    last_vehicle_id: Option<i64>,
    last_seen_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
}

pub(crate) async fn remember_vehicle(pool: &PgPool, raw_id: &str, vehicle_id: i64) {
    let hash = sha256_hex(raw_id);
    let _ = sqlx::query(
        "UPDATE sessions SET last_vehicle_id = $2
         WHERE id_hash = $1 AND revoked_at IS NULL
           AND EXISTS (SELECT 1 FROM vehicle_access a
                       JOIN sessions s ON s.user_id = a.user_id
                       WHERE s.id_hash = $1 AND a.vehicle_id = $2)",
    )
    .bind(hash)
    .bind(vehicle_id)
    .execute(pool)
    .await;
}

pub(crate) async fn revoke_session(
    pool: &PgPool,
    actor: i64,
    id_hash: &str,
) -> Result<(), AppError> {
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE id_hash = $1 AND revoked_at IS NULL")
        .bind(id_hash)
        .execute(pool)
        .await?;
    audit(pool, Some(actor), "session.revoke", "ok", "{}").await;
    Ok(())
}

/// Outcome of typing the password again before a sensitive action.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reauth {
    Confirmed,
    Wrong,
    /// Too many failures from this address or for this account: retry later.
    Locked,
}

/// Checks the signed-in user's password again before a sensitive action (`action`
/// names it in the audit log). Failures go through the sign-in throttle with the same
/// subjects, so they count as failed sign-ins. The password is never logged.
pub(crate) async fn reauthenticate(
    pool: &PgPool,
    user_id: i64,
    password: &str,
    ip: &str,
    action: &str,
) -> Result<Reauth, AppError> {
    let (username, hash): (String, String) =
        sqlx::query_as("SELECT username, password_hash FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_one(pool)
            .await?;
    let ip_key = format!("ip:{ip}");
    let user_key = format!("acct:{username}");
    let detail = serde_json::json!({ "action": action }).to_string();
    if throttle_blocked(pool, &ip_key).await? || throttle_blocked(pool, &user_key).await? {
        audit(pool, Some(user_id), "reauth", "locked", &detail).await;
        return Ok(Reauth::Locked);
    }
    if password.len() > 1024 || !verify_password(&hash, password) {
        throttle_fail(pool, &ip_key, Lockout::Hard).await?;
        throttle_fail(pool, &user_key, Lockout::Soft).await?;
        audit(pool, Some(user_id), "reauth", "failure", &detail).await;
        return Ok(Reauth::Wrong);
    }
    throttle_clear(pool, &ip_key).await?;
    throttle_clear(pool, &user_key).await?;
    audit(pool, Some(user_id), "reauth", "ok", &detail).await;
    Ok(Reauth::Confirmed)
}

pub(crate) async fn change_password(
    pool: &PgPool,
    user_id: i64,
    password: &str,
    keep_session: &str,
) -> Result<(), AppError> {
    if password.chars().count() < 12 {
        return Err(AppError::message(
            "password must have at least 12 characters",
        ));
    }
    let hash = hash_password(password)?;
    sqlx::query("UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1")
        .bind(user_id)
        .bind(hash)
        .execute(pool)
        .await?;
    audit(pool, Some(user_id), "password.change", "ok", "{}").await;
    crate::devices::revoke_user(
        pool,
        user_id,
        "password.change",
        Some(&sha256_hex(keep_session)),
    )
    .await?;
    Ok(())
}

pub(crate) async fn password_matches(
    pool: &PgPool,
    user_id: i64,
    password: &str,
) -> Result<bool, AppError> {
    let hash: (String,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(pool)
        .await?;
    Ok(verify_password(&hash.0, password))
}

/// `otpauth://` URI for an authenticator app. The issuer is Tailsa.
pub(crate) fn otpauth_uri(username: &str, secret: &str) -> String {
    format!(
        "otpauth://totp/{}:{}?secret={secret}&issuer={}&algorithm=SHA1&digits=6&period=30",
        uri_encode("Tailsa"),
        uri_encode(username),
        uri_encode("Tailsa"),
    )
}

pub(crate) fn grouped_secret(secret: &str) -> String {
    secret
        .chars()
        .collect::<Vec<_>>()
        .chunks(4)
        .map(|chunk| chunk.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Keeps one pending secret on this session for 15 minutes.
///
/// A later call returns the same secret until it expires, unless `force` is set.
pub(crate) async fn ensure_pending_totp(
    app: &AppState,
    session_id: &str,
    user_id: i64,
    force: bool,
) -> Result<String, AppError> {
    let hash = sha256_hex(session_id);
    if !force
        && let Some(secret) =
            pending_secret(&app.inner.db, &app.inner.config, &hash, user_id).await?
    {
        return Ok(base32(&secret));
    }
    let raw = crypto::random_token().map_err(|_| AppError::message("entropy failed"))?;
    let raw = raw.into_bytes();
    let key = totp_key(&app.inner.config)?;
    let sealed =
        crypto::seal(key.primary(), &raw).map_err(|_| AppError::message("could not store totp"))?;
    let updated = sqlx::query(
        "UPDATE sessions
         SET totp_pending = $2, totp_pending_until = now() + interval '15 minutes'
         WHERE id_hash = $1 AND user_id = $3",
    )
    .bind(&hash)
    .bind(&sealed)
    .bind(user_id)
    .execute(&app.inner.db)
    .await?
    .rows_affected();
    if updated == 0 {
        return Err(AppError::message("session expired"));
    }
    audit(&app.inner.db, Some(user_id), "2fa.enroll", "ok", "{}").await;
    Ok(base32(&raw))
}

pub(crate) enum TotpConfirm {
    Accepted(Vec<String>),
    Rejected,
    Expired,
}

pub(crate) async fn confirm_totp(
    app: &AppState,
    session_id: &str,
    user_id: i64,
    code: &str,
) -> Result<TotpConfirm, AppError> {
    let hash = sha256_hex(session_id);
    let Some(secret) = pending_secret(&app.inner.db, &app.inner.config, &hash, user_id).await?
    else {
        return Ok(TotpConfirm::Expired);
    };
    if !totp_matches(&secret, code, unix_now()) {
        audit(&app.inner.db, Some(user_id), "2fa.confirm", "failure", "{}").await;
        return Ok(TotpConfirm::Rejected);
    }
    let key = totp_key(&app.inner.config)?;
    let sealed = crypto::seal(key.primary(), &secret)
        .map_err(|_| AppError::message("could not store totp"))?;
    let mut codes = Vec::with_capacity(8);
    for _ in 0..8 {
        codes.push(recovery_code()?);
    }
    let mut tx = app.inner.db.begin().await?;
    sqlx::query("DELETE FROM recovery_codes WHERE user_id = $1 AND used_at IS NULL")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    for code in &codes {
        sqlx::query("INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)")
            .bind(user_id)
            .bind(sha256_hex(code))
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "UPDATE users
         SET totp_secret = $2, totp_enabled = true, recovery_preview = NULL
         WHERE id = $1",
    )
    .bind(user_id)
    .bind(&sealed)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE sessions SET totp_pending = NULL, totp_pending_until = NULL WHERE id_hash = $1",
    )
    .bind(&hash)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    audit(&app.inner.db, Some(user_id), "2fa.confirm", "ok", "{}").await;
    crate::devices::revoke_user(&app.inner.db, user_id, "2fa.confirm", Some(&hash)).await?;
    Ok(TotpConfirm::Accepted(codes))
}

async fn pending_secret(
    pool: &PgPool,
    config: &Config,
    session_hash: &str,
    user_id: i64,
) -> Result<Option<Vec<u8>>, AppError> {
    let row: Option<(Vec<u8>,)> = sqlx::query_as(
        "SELECT totp_pending FROM sessions
         WHERE id_hash = $1 AND user_id = $2
           AND totp_pending IS NOT NULL AND totp_pending_until > now()",
    )
    .bind(session_hash)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    let Some((sealed,)) = row else {
        return Ok(None);
    };
    let key = totp_key(config)?;
    let secret = crypto::open_payload_with(&sealed, Some(&key))
        .map_err(|_| AppError::message("totp unreadable"))?;
    Ok(Some(secret))
}

fn uri_encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

pub(crate) async fn create_user(
    pool: &PgPool,
    actor: i64,
    username: &str,
    password: &str,
    role: &str,
) -> Result<(), AppError> {
    if !matches!(role, "admin" | "user") || username.trim().is_empty() {
        return Err(AppError::message("user name and role are required"));
    }
    let hash = hash_password(password)?;
    sqlx::query(
        "INSERT INTO users (username, password_hash, role, must_change_password, totp_enabled)
         VALUES ($1, $2, $3, true, false)",
    )
    .bind(username.trim())
    .bind(hash)
    .bind(role)
    .execute(pool)
    .await?;
    audit(
        pool,
        Some(actor),
        "user.create",
        "ok",
        &serde_json::json!({ "username": username.trim(), "role": role }).to_string(),
    )
    .await;
    Ok(())
}

pub(crate) async fn set_vehicle_access(
    pool: &PgPool,
    actor: i64,
    user_id: i64,
    vehicle_id: i64,
    role: Option<&str>,
) -> Result<(), AppError> {
    match role {
        Some(role) if matches!(role, "owner" | "viewer") => {
            sqlx::query(
                "INSERT INTO vehicle_access (user_id, vehicle_id, role) VALUES ($1, $2, $3)
                 ON CONFLICT (user_id, vehicle_id) DO UPDATE SET role = EXCLUDED.role",
            )
            .bind(user_id)
            .bind(vehicle_id)
            .bind(role)
            .execute(pool)
            .await?;
        }
        None => {
            sqlx::query("DELETE FROM vehicle_access WHERE user_id = $1 AND vehicle_id = $2")
                .bind(user_id)
                .bind(vehicle_id)
                .execute(pool)
                .await?;
        }
        _ => return Err(AppError::message("vehicle role must be owner or viewer")),
    }
    audit(pool, Some(actor), "vehicle_access", "ok", "{}").await;
    Ok(())
}

/// Change asked by an admin for another account (or their own role, which is refused).
#[derive(Debug, Default)]
pub(crate) struct UserChange<'a> {
    /// `admin` or `user`.
    pub role: Option<&'a str>,
    /// New temporary password; the user must change it at the next sign-in.
    pub password: Option<&'a str>,
    /// Turn off two-factor authentication and drop the recovery codes: the user enrolls again.
    pub reset_totp: bool,
}

/// Locks every admin row until the transaction ends and returns their ids, so two
/// changes that could remove the last admin run one after the other.
async fn lock_admins(tx: &mut sqlx::PgConnection) -> Result<Vec<i64>, AppError> {
    Ok(
        sqlx::query_scalar("SELECT id FROM users WHERE role = 'admin' ORDER BY id FOR UPDATE")
            .fetch_all(&mut *tx)
            .await?,
    )
}

/// The actor must still be an admin once the admin rows are locked: the HTTP check ran
/// before, and another admin may have demoted or deleted them since.
fn still_admin(admins: &[i64], actor: i64) -> Result<(), AppError> {
    if admins.contains(&actor) {
        Ok(())
    } else {
        Err(AppError::message("only an administrator can do this"))
    }
}

/// Signs the account out everywhere: browser sessions and remembered devices.
async fn sign_out_everywhere(pool: &PgPool, user_id: i64, reason: &str) -> Result<(), AppError> {
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL")
        .bind(user_id)
        .execute(pool)
        .await?;
    crate::devices::revoke_user(pool, user_id, reason, None).await
}

pub(crate) async fn update_user(
    pool: &PgPool,
    actor: i64,
    user_id: i64,
    change: &UserChange<'_>,
) -> Result<(), AppError> {
    if let Some(role) = change.role
        && !matches!(role, "admin" | "user")
    {
        return Err(AppError::message("role must be admin or user"));
    }
    if (change.password.is_some() || change.reset_totp) && user_id == actor {
        return Err(AppError::message(
            "change your own password and two-factor authentication from your profile",
        ));
    }
    // Hashed before the locks: argon2 is slow on purpose.
    let hash = match change.password {
        Some(password) if password.chars().count() < 12 => {
            return Err(AppError::message(
                "password must have at least 12 characters",
            ));
        }
        Some(password) => Some(hash_password(password)?),
        None => None,
    };
    let mut tx = pool.begin().await?;
    let admins = lock_admins(&mut tx).await?;
    still_admin(&admins, actor)?;
    let current: Option<String> =
        sqlx::query_scalar("SELECT role FROM users WHERE id = $1 FOR UPDATE")
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some(current) = current else {
        return Err(AppError::message("unknown user"));
    };
    let demoted = current == "admin" && change.role == Some("user");
    if let Some(role) = change.role
        && role != current
    {
        if user_id == actor {
            return Err(AppError::message("you cannot change your own role"));
        }
        if demoted && !admins.iter().any(|&id| id != user_id) {
            return Err(AppError::message("the last administrator must stay one"));
        }
        sqlx::query("UPDATE users SET role = $2 WHERE id = $1")
            .bind(user_id)
            .bind(role)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(hash) = &hash {
        sqlx::query(
            "UPDATE users SET password_hash = $2, must_change_password = true WHERE id = $1",
        )
        .bind(user_id)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    }
    if change.reset_totp {
        sqlx::query("UPDATE users SET totp_enabled = false, totp_secret = NULL WHERE id = $1")
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM recovery_codes WHERE user_id = $1")
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
    }
    let reset = hash.is_some() || change.reset_totp;
    // API tokens keep their scopes whatever the role: a demoted or reset account loses them.
    let revoke_tokens = demoted || reset;
    if revoke_tokens {
        sqlx::query(
            "UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    }
    if reset {
        sqlx::query(
            "UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    if reset {
        sign_out_everywhere(pool, user_id, "admin.reset").await?;
    }
    let detail = serde_json::json!({
        "user_id": user_id,
        "role": change.role,
        "password_reset": hash.is_some(),
        "totp_reset": change.reset_totp,
        "tokens_revoked": revoke_tokens,
    });
    audit(pool, Some(actor), "user.update", "ok", &detail.to_string()).await;
    Ok(())
}

pub(crate) async fn delete_user(pool: &PgPool, actor: i64, user_id: i64) -> Result<(), AppError> {
    if user_id == actor {
        return Err(AppError::message("you cannot delete your own account"));
    }
    let mut tx = pool.begin().await?;
    let admins = lock_admins(&mut tx).await?;
    still_admin(&admins, actor)?;
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT role, username FROM users WHERE id = $1 FOR UPDATE")
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((role, username)) = row else {
        return Err(AppError::message("unknown user"));
    };
    if role == "admin" && !admins.iter().any(|&id| id != user_id) {
        return Err(AppError::message(
            "the last administrator cannot be deleted",
        ));
    }
    // Sessions, devices, passkeys, tokens and vehicle access go with the row (ON DELETE CASCADE).
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let detail = serde_json::json!({ "user_id": user_id, "username": username });
    audit(pool, Some(actor), "user.delete", "ok", &detail.to_string()).await;
    Ok(())
}

pub(crate) async fn accessible_vehicles(pool: &PgPool, user_id: i64) -> Result<Vec<i64>, AppError> {
    let rows: Vec<(i64,)> = sqlx::query_as(
        "SELECT vehicle_id FROM vehicle_access WHERE user_id = $1 ORDER BY vehicle_id",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|row| row.0).collect())
}

#[derive(sqlx::FromRow)]
pub(crate) struct TokenRecord {
    pub id: i64,
    pub user_id: Option<i64>,
    pub scopes: Vec<String>,
    pub vehicle_ids: Option<Vec<i64>>,
}

pub(crate) async fn authenticate_token(
    pool: &PgPool,
    raw: &str,
) -> Result<Option<TokenRecord>, AppError> {
    let hash = sha256_hex(raw);
    let row = sqlx::query_as::<_, TokenRecord>(
        "SELECT id, user_id, scopes, vehicle_ids
         FROM api_tokens
         WHERE token_hash = $1 AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > now())",
    )
    .bind(hash)
    .fetch_optional(pool)
    .await?;
    if let Some(token) = &row {
        let _ = sqlx::query("UPDATE api_tokens SET last_used_at = now() WHERE id = $1")
            .bind(token.id)
            .execute(pool)
            .await;
    }
    Ok(row)
}

/// What authorized a long-lived connection, kept to check it again later.
#[derive(Clone, Debug)]
pub(crate) enum Credential {
    /// Browser session, by the SHA-256 of its cookie value.
    Session { id_hash: String },
    /// API token, by id.
    Token { id: i64 },
}

/// The credential still opens the API: not revoked, not expired, and for a
/// session not idle. Read-only: it does not extend the session.
pub(crate) async fn credential_active(
    pool: &PgPool,
    credential: &Credential,
) -> Result<bool, AppError> {
    match credential {
        Credential::Session { id_hash } => {
            let row = sqlx::query_as::<_, (DateTime<Utc>, DateTime<Utc>, Option<DateTime<Utc>>)>(
                "SELECT last_seen_at, expires_at, revoked_at FROM sessions WHERE id_hash = $1",
            )
            .bind(id_hash)
            .fetch_optional(pool)
            .await?;
            let now = Utc::now();
            Ok(row.is_some_and(|(last_seen, expires, revoked)| {
                revoked.is_none() && expires > now && last_seen + IDLE > now
            }))
        }
        Credential::Token { id } => Ok(sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM api_tokens WHERE id = $1 AND revoked_at IS NULL
                            AND (expires_at IS NULL OR expires_at > now()))",
        )
        .bind(id)
        .fetch_one(pool)
        .await?),
    }
}

pub(crate) async fn audit(
    pool: &PgPool,
    actor: Option<i64>,
    action: &str,
    outcome: &str,
    detail: &str,
) {
    let detail = if serde_json::from_str::<serde_json::Value>(detail).is_ok() {
        detail
    } else {
        "{}"
    };
    let _ = sqlx::query(
        "INSERT INTO audit_log (actor_user_id, action, outcome, detail) VALUES ($1, $2, $3, $4::jsonb)",
    )
    .bind(actor)
    .bind(action)
    .bind(outcome)
    .bind(detail)
    .execute(pool)
    .await;
}

pub(crate) fn session_cookie(id: &str) -> String {
    format!(
        "{SESSION_COOKIE}={id}; HttpOnly; Secure; Path=/; Max-Age={ABSOLUTE_SECS}; SameSite=Strict"
    )
}

pub(crate) fn clear_session_cookie() -> &'static str {
    "__Host-tl_session=; HttpOnly; Secure; Path=/; Max-Age=0; SameSite=Strict"
}

pub(crate) fn origin_allowed(method: &Method, headers: &HeaderMap, public_base: &str) -> bool {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return true;
    }
    let site = headers
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok());
    // `same-site` would allow a sibling subdomain such as `other.b-612.fr`.
    if let Some(site) = site
        && !matches!(site, "same-origin" | "none")
    {
        return false;
    }
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.trim_end_matches('/'));
    // `Referrer-Policy: no-referrer` makes browsers send `Origin: null` on a
    // same-origin form POST. Accept that opaque origin only with `same-origin`.
    if origin == Some("null") {
        return site == Some("same-origin");
    }
    let matches = origin.is_some_and(|origin| origin_matches(origin, headers, public_base));
    if site == Some("none") {
        return matches;
    }
    origin.is_none_or(|_| matches)
}

/// A WebSocket handshake from a browser page of this origin.
///
/// Browsers always send `Origin` on a WebSocket upgrade, and `SameSite`
/// cookies do not stop cross-site WebSocket hijacking, so a session-backed
/// socket requires an explicit matching `Origin`.
pub(crate) fn websocket_origin_allowed(headers: &HeaderMap, public_base: &str) -> bool {
    headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.trim_end_matches('/'))
        .is_some_and(|origin| origin != "null" && origin_matches(origin, headers, public_base))
}

fn origin_matches(origin: &str, headers: &HeaderMap, public_base: &str) -> bool {
    if origin == public_base.trim_end_matches('/') {
        return true;
    }
    headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|host| origin.ends_with(&format!("//{host}")))
}

pub(crate) fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("unknown")
        .to_owned()
}

fn hash_password(password: &str) -> Result<String, AppError> {
    if password.is_empty() {
        return Err(AppError::message("password is empty"));
    }
    let salt = SaltString::generate(&mut argon2::password_hash::rand_core::OsRng);
    hasher()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| AppError::message("password hash failed"))
}

/// An argon2 hash for test accounts.
#[cfg(test)]
pub(crate) fn test_password_hash(password: &str) -> String {
    hash_password(password).expect("argon2 hash")
}

fn verify_password(hash: &str, password: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    hasher()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

/// Fixed argon2id hash used only to equalise login timing for unknown usernames.
fn dummy_password_hash() -> &'static str {
    use std::sync::OnceLock;
    static HASH: OnceLock<String> = OnceLock::new();
    HASH.get_or_init(|| hash_password("timing-oracle-dummy-password").expect("dummy password hash"))
}

fn hasher() -> Argon2<'static> {
    let params = Params::new(19 * 1024, 2, 1, None).expect("argon2id parameters");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
}

/// Key for authenticator secrets: the encryption key, which is always set in production
/// (`Config::ensure_encryption_key`). Secrets sealed by older builds with a key derived from
/// `TESLA_CLIENT_SECRET` still open, and `reseal_totp_secrets` moves them to the new key at
/// startup, so rotating the Tesla client secret no longer disables two-factor sign-in.
fn totp_key(config: &Config) -> Result<crypto::EncryptionKey, AppError> {
    let legacy = crypto::derive_encryption_key(config.client_secret.expose_secret())?;
    match config
        .token_encryption_key
        .as_deref()
        .filter(|key| !key.trim().is_empty())
    {
        Some(material) => Ok(crypto::derive_encryption_key(material)?.with_fallback(&legacy)),
        None => Ok(legacy),
    }
}

/// Re-seals authenticator secrets that only open with a fallback key.
pub(crate) async fn reseal_totp_secrets(pool: &PgPool, config: &Config) -> Result<(), AppError> {
    let key = totp_key(config)?;
    let rows: Vec<(i64, Vec<u8>)> =
        sqlx::query_as("SELECT id, totp_secret FROM users WHERE totp_secret IS NOT NULL")
            .fetch_all(pool)
            .await?;
    let mut moved = 0_u32;
    for (id, sealed) in rows {
        if key.opens_with_primary(&sealed) {
            continue;
        }
        let Ok(mut secret) = crypto::open_payload_with(&sealed, Some(&key)) else {
            tracing::warn!(
                user_id = id,
                "authenticator secret does not open with any known key"
            );
            continue;
        };
        let resealed = crypto::seal(key.primary(), &secret).map_err(AppError::message);
        zeroize::Zeroize::zeroize(&mut secret);
        sqlx::query("UPDATE users SET totp_secret = $2 WHERE id = $1")
            .bind(id)
            .bind(resealed?)
            .execute(pool)
            .await?;
        moved += 1;
    }
    if moved > 0 {
        tracing::info!(
            count = moved,
            "authenticator secrets moved to the encryption key"
        );
    }
    Ok(())
}

async fn second_factor(
    pool: &PgPool,
    user: &UserRow,
    code: &str,
    config: &Config,
) -> Result<bool, AppError> {
    let code = code.trim();
    if code.is_empty() {
        return Ok(false);
    }
    if let Some(sealed) = &user.totp_secret {
        let key = totp_key(config)?;
        if let Ok(secret) = crypto::open_payload_with(sealed, Some(&key))
            && totp_matches(&secret, code, unix_now())
        {
            return Ok(true);
        }
    }
    let hash = sha256_hex(code);
    let used = sqlx::query(
        "UPDATE recovery_codes SET used_at = now()
         WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL",
    )
    .bind(user.id)
    .bind(hash)
    .execute(pool)
    .await?;
    Ok(used.rows_affected() == 1)
}

fn totp_matches(secret: &[u8], code: &str, now: u64) -> bool {
    let Ok(presented) = code.trim().parse::<u32>() else {
        return false;
    };
    let step = 30;
    let current = now / step;
    let mut matched = false;
    for counter in current.saturating_sub(1)..=current.saturating_add(1) {
        let expected = format!("{:06}", hotp(secret, counter));
        let presented = format!("{presented:06}");
        if crate::crypto::constant_time_eq(expected.as_bytes(), presented.as_bytes()) {
            matched = true;
        }
    }
    matched
}

fn hotp(secret: &[u8], counter: u64) -> u32 {
    let mut mac = Hmac::<Sha1>::new_from_slice(secret).expect("hmac key");
    mac.update(&counter.to_be_bytes());
    let bytes = mac.finalize().into_bytes();
    let offset = (bytes[19] & 0x0f) as usize;
    let bin = u32::from_be_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]) & 0x7fff_ffff;
    bin % 1_000_000
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn recovery_code() -> Result<String, AppError> {
    let raw = crypto::random_token().map_err(|_| AppError::message("entropy failed"))?;
    Ok(raw.chars().take(10).collect())
}

fn base32(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut out = String::new();
    let mut buffer = 0u32;
    let mut bits = 0;
    for byte in bytes {
        buffer = (buffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let index = ((buffer >> bits) & 0x1f) as usize;
            out.push(ALPHABET[index] as char);
        }
    }
    if bits > 0 {
        let index = ((buffer << (5 - bits)) & 0x1f) as usize;
        out.push(ALPHABET[index] as char);
    }
    out
}

pub(crate) async fn insert_session<'e>(
    db: impl sqlx::PgExecutor<'e>,
    user_id: i64,
    ip: &str,
) -> Result<IssuedSession, AppError> {
    let id = crypto::random_token().map_err(|_| AppError::message("entropy failed"))?;
    let expires = Utc::now() + ChronoDuration::seconds(ABSOLUTE_SECS);
    sqlx::query("INSERT INTO sessions (id_hash, user_id, expires_at, ip) VALUES ($1, $2, $3, $4)")
        .bind(sha256_hex(&id))
        .bind(user_id)
        .bind(expires)
        .bind(ip)
        .execute(db)
        .await?;
    Ok(IssuedSession {
        id,
        user_id,
        two_factor: false,
    })
}

#[derive(sqlx::FromRow)]
struct ThrottleRow {
    next_at: Option<DateTime<Utc>>,
    locked_until: Option<DateTime<Utc>>,
}

async fn throttle_blocked(pool: &PgPool, subject: &str) -> Result<bool, AppError> {
    let row = sqlx::query_as::<_, ThrottleRow>(
        "SELECT next_at, locked_until FROM login_throttle WHERE subject = $1",
    )
    .bind(subject)
    .fetch_optional(pool)
    .await?;
    let Some(ThrottleRow {
        next_at,
        locked_until,
    }) = row
    else {
        return Ok(false);
    };
    let now = Utc::now();
    Ok(locked_until.is_some_and(|until| until > now) || next_at.is_some_and(|until| until > now))
}

/// How a throttle subject reacts to repeated failures.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Lockout {
    /// A client address: locked for 15 minutes after 8 failures.
    Hard,
    /// An account name: never locked, the delay grows to at most a minute. Anyone can
    /// type a user name, so a hard lock would let a stranger keep the owner out.
    Soft,
}

const SOFT_MAX_DELAY_SECS: i64 = 60;

async fn throttle_fail(pool: &PgPool, subject: &str, lockout: Lockout) -> Result<(), AppError> {
    let failures: i32 = sqlx::query_as(
        "INSERT INTO login_throttle (subject, failures) VALUES ($1, 1)
         ON CONFLICT (subject) DO UPDATE SET failures = login_throttle.failures + 1
         RETURNING failures",
    )
    .bind(subject)
    .fetch_one(pool)
    .await
    .map(|(count,)| count)?;
    if lockout == Lockout::Hard && failures >= 8 {
        sqlx::query(
            "UPDATE login_throttle SET locked_until = now() + interval '15 minutes', next_at = NULL WHERE subject = $1",
        )
        .bind(subject)
        .execute(pool)
        .await?;
        tracing::warn!(subject, failures, "login locked for 15 minutes");
    } else if failures >= 5 {
        let delay = (1_i64 << (failures - 5).min(16)).min(if lockout == Lockout::Soft {
            SOFT_MAX_DELAY_SECS
        } else {
            i64::MAX
        });
        sqlx::query("UPDATE login_throttle SET next_at = now() + make_interval(secs => $2) WHERE subject = $1")
            .bind(subject)
            .bind(delay)
            .execute(pool)
            .await?;
        tracing::warn!(subject, failures, delay_secs = delay, "login delayed");
    }
    Ok(())
}

async fn throttle_clear(pool: &PgPool, subject: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM login_throttle WHERE subject = $1")
        .bind(subject)
        .execute(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn current_totp(secret_b32: &str) -> Option<String> {
    let bytes = decode_base32(secret_b32)?;
    Some(format!("{:06}", hotp(&bytes, unix_now() / 30)))
}

#[cfg(test)]
fn decode_base32(value: &str) -> Option<Vec<u8>> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut buffer = 0_u32;
    let mut bits = 0;
    let mut out = Vec::new();
    for ch in value.chars() {
        if ch == ' ' {
            continue;
        }
        let index = ALPHABET.iter().position(|item| *item == ch as u8)?;
        buffer = (buffer << 5) | u32::try_from(index).unwrap_or(0);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_authenticator_issuer_is_tailsa() {
        assert_eq!(
            super::otpauth_uri("ana", "ABC"),
            "otpauth://totp/Tailsa:ana?secret=ABC&issuer=Tailsa&algorithm=SHA1&digits=6&period=30"
        );
    }

    use super::{Principal, base32, hotp, origin_allowed, totp_matches};

    #[test]
    fn needs_setup_ignores_missing_totp_when_not_required() {
        let principal = Principal {
            raw_id: String::new(),
            user_id: 1,
            username: "admin".into(),
            role: "admin".into(),
            must_change_password: false,
            totp_enabled: false,
            totp_required: false,
            last_vehicle: None,
        };
        assert!(!principal.needs_setup());
        let still_password = Principal {
            must_change_password: true,
            ..principal
        };
        assert!(still_password.needs_setup());
    }
    use axum::http::{HeaderMap, Method};

    #[test]
    fn totp_accepts_the_current_counter_only() {
        let secret = b"12345678901234567890";
        let code = hotp(secret, 1);
        let now = 30;
        assert!(totp_matches(secret, &format!("{code:06}"), now));
        assert!(!totp_matches(secret, "000000", now));
        assert_eq!(base32(b"f"), "MY");
        let raw = b"abcdefghijklmnopqrstuvwxyz0123456789!!!";
        let encoded = base32(raw);
        let code = super::current_totp(&encoded).expect("code");
        assert!(totp_matches(raw, &code, super::unix_now()));
    }

    #[test]
    fn cross_site_posts_are_rejected() {
        let mut headers = HeaderMap::new();
        headers.insert("sec-fetch-site", "cross-site".parse().unwrap());
        assert!(!origin_allowed(
            &Method::POST,
            &headers,
            "https://logger.example"
        ));
        headers.insert("sec-fetch-site", "same-origin".parse().unwrap());
        headers.insert("origin", "https://logger.example".parse().unwrap());
        assert!(origin_allowed(
            &Method::POST,
            &headers,
            "https://logger.example"
        ));
        assert!(origin_allowed(
            &Method::GET,
            &headers,
            "https://logger.example"
        ));
    }

    #[test]
    fn null_origin_is_allowed_only_for_a_same_origin_fetch() {
        let base = "https://tsl.b-612.fr";
        let mut headers = HeaderMap::new();
        headers.insert("origin", "null".parse().unwrap());
        headers.insert("sec-fetch-site", "same-origin".parse().unwrap());
        assert!(origin_allowed(&Method::POST, &headers, base));

        headers.insert("sec-fetch-site", "cross-site".parse().unwrap());
        assert!(!origin_allowed(&Method::POST, &headers, base));

        headers.remove("sec-fetch-site");
        assert!(!origin_allowed(&Method::POST, &headers, base));

        headers.insert("sec-fetch-site", "none".parse().unwrap());
        assert!(!origin_allowed(&Method::POST, &headers, base));

        headers.insert("origin", "https://evil.example".parse().unwrap());
        headers.insert("sec-fetch-site", "same-origin".parse().unwrap());
        assert!(!origin_allowed(&Method::POST, &headers, base));

        headers.insert("origin", "https://tsl.b-612.fr".parse().unwrap());
        headers.insert("sec-fetch-site", "same-site".parse().unwrap());
        assert!(!origin_allowed(&Method::POST, &headers, base));

        headers.insert("sec-fetch-site", "none".parse().unwrap());
        assert!(origin_allowed(&Method::POST, &headers, base));
    }

    #[tokio::test]
    async fn bootstrap_session_is_hashed_and_legacy_tokens_keep_read_scope() {
        let Some(db) = crate::test_util::TestDb::migrated("identity").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let token = "tl_existing";
        sqlx::query("INSERT INTO api_tokens (name, token_hash) VALUES ('ha', $1)")
            .bind(crate::crypto::sha256_hex(token))
            .execute(&db.pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO vehicles (vin, name) VALUES ('5YJ30000000000001', 'Red')")
            .execute(&db.pool)
            .await
            .unwrap();
        let login = super::login(&state, "admin", "test-password", "", "127.0.0.1")
            .await
            .unwrap();
        let super::LoginResult::Session(issued) = login else {
            panic!("expected a session");
        };
        let stored: (String,) = sqlx::query_as("SELECT id_hash FROM sessions")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_ne!(stored.0, issued.id);
        assert_eq!(stored.0, crate::crypto::sha256_hex(&issued.id));
        let scopes: (Vec<String>,) =
            sqlx::query_as("SELECT scopes FROM api_tokens WHERE name = 'ha'")
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert!(scopes.0.iter().any(|scope| scope == "read"));
        assert!(scopes.0.iter().any(|scope| scope == "read:live"));
        let access: (i64,) = sqlx::query_as("SELECT count(*) FROM vehicle_access")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(access.0, 1);
        let loaded = super::load_session(&db.pool, &issued.id, true)
            .await
            .unwrap()
            .unwrap();
        assert!(loaded.needs_setup());
        assert!(loaded.is_admin());
    }

    #[tokio::test]
    async fn authenticator_secrets_sealed_with_the_client_secret_move_to_the_encryption_key() {
        let Some(db) = crate::test_util::TestDb::migrated("identity-totp-reseal").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let mut config = state.inner.config.clone();
        config.token_encryption_key = Some("a-dedicated-encryption-key".to_owned());
        super::bootstrap(&db.pool, &config).await.unwrap();
        // What an older build stored when TESLA_TOKEN_ENCRYPTION_KEY was unset.
        let legacy = crate::crypto::derive_encryption_key(secrecy::ExposeSecret::expose_secret(
            &config.client_secret,
        ))
        .unwrap();
        let sealed = crate::crypto::seal(legacy.primary(), b"12345678901234567890").unwrap();
        sqlx::query(
            "UPDATE users SET totp_secret = $1, totp_enabled = true WHERE username = 'admin'",
        )
        .bind(&sealed)
        .execute(&db.pool)
        .await
        .unwrap();

        super::reseal_totp_secrets(&db.pool, &config).await.unwrap();

        let (stored,): (Vec<u8>,) =
            sqlx::query_as("SELECT totp_secret FROM users WHERE username = 'admin'")
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert_ne!(stored, sealed);
        let current = crate::crypto::derive_encryption_key("a-dedicated-encryption-key").unwrap();
        assert!(current.opens_with_primary(&stored));
        // A new Tesla client secret no longer matters.
        config.client_secret = secrecy::SecretString::from("rotated-client-secret".to_owned());
        let key = super::totp_key(&config).unwrap();
        assert_eq!(
            crate::crypto::open_payload_with(&stored, Some(&key)).unwrap(),
            b"12345678901234567890"
        );
    }

    #[tokio::test]
    async fn failed_logins_never_lock_the_account_itself() {
        let Some(db) = crate::test_util::TestDb::migrated("identity-soft-lock").await else {
            return;
        };
        for _ in 0..20 {
            super::throttle_fail(&db.pool, "acct:admin", super::Lockout::Soft)
                .await
                .unwrap();
            super::throttle_fail(&db.pool, "ip:198.51.100.7", super::Lockout::Hard)
                .await
                .unwrap();
        }
        let (locked, delay): (Option<chrono::DateTime<chrono::Utc>>, Option<f64>) = sqlx::query_as(
            "SELECT locked_until, EXTRACT(EPOCH FROM next_at - now())::float8
             FROM login_throttle WHERE subject = 'acct:admin'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(locked.is_none());
        assert!(delay.unwrap() <= 60.0);
        let (ip_locked,): (Option<chrono::DateTime<chrono::Utc>>,) = sqlx::query_as(
            "SELECT locked_until FROM login_throttle WHERE subject = 'ip:198.51.100.7'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(ip_locked.is_some());
    }

    #[tokio::test]
    async fn confirming_a_new_totp_secret_forgets_every_device() {
        let Some(db) = crate::test_util::TestDb::migrated("identity-totp-devices").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let super::LoginResult::Session(issued) =
            super::login(&state, "admin", "test-password", "", "127.0.0.1")
                .await
                .unwrap()
        else {
            panic!("expected a session");
        };
        let (user_id,): (i64,) = sqlx::query_as("SELECT id FROM users WHERE username = 'admin'")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        let device = crate::devices::issue(&db.pool, user_id, "other-session", "ua", "ip")
            .await
            .unwrap();
        super::ensure_pending_totp(&state, &issued.id, user_id, true)
            .await
            .unwrap();
        let secret = super::pending_secret(
            &db.pool,
            &state.inner.config,
            &crate::crypto::sha256_hex(&issued.id),
            user_id,
        )
        .await
        .unwrap()
        .unwrap();
        let code = format!("{:06}", super::hotp(&secret, super::unix_now() / 30));
        let confirmed = super::confirm_totp(&state, &issued.id, user_id, &code)
            .await
            .unwrap();
        assert!(matches!(confirmed, super::TotpConfirm::Accepted(_)));
        let outcome = crate::devices::refresh(&db.pool, device.raw_for_tests(), "ip", true)
            .await
            .unwrap();
        assert!(matches!(outcome, crate::devices::Refresh::Rejected));
    }
}
