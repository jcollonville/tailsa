// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! "Remember this device": long-lived refresh tokens for the Tailsa app.
//!
//! A full sign-in (password and second factor) may issue a refresh token: 256
//! random bits in the `__Secure-tl_refresh` cookie, scoped to
//! [`REFRESH_PATH`]. Only its SHA-256 is stored, in `device_tokens`. Each use
//! rotates it: the row is marked replaced and a successor of the same family
//! is issued with a new short session. A replaced token presented again after
//! [`GRACE`] is a reuse (the cookie was copied): the whole family and the
//! sessions it issued are revoked and the event is audited.

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;

use crate::crypto::{self, sha256_hex};
use crate::error::AppError;
use crate::identity;

pub(crate) const REFRESH_COOKIE: &str = "__Secure-tl_refresh";
pub(crate) const REFRESH_PATH: &str = "/api/v1/auth/refresh";
/// A token unused for this long expires (each refresh issues a fresh one).
pub(crate) const SLIDING: Duration = Duration::days(30);
/// A family never outlives the sign-in by more than this.
pub(crate) const ABSOLUTE: Duration = Duration::days(90);
/// Two refreshes racing with the same cookie (two tabs, a lost response) are not a reuse.
pub(crate) const GRACE: Duration = Duration::seconds(10);
const LABEL_MAX: usize = 120;

/// A freshly issued raw refresh token. Never logged.
pub(crate) struct DeviceToken {
    raw: String,
    max_age: i64,
}

impl std::fmt::Debug for DeviceToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DeviceToken(<redacted>)")
    }
}

impl DeviceToken {
    #[cfg(test)]
    pub(crate) fn raw_for_tests(&self) -> &str {
        &self.raw
    }

    /// `Set-Cookie` value carrying this token.
    pub(crate) fn cookie(&self) -> String {
        format!(
            "{REFRESH_COOKIE}={}; HttpOnly; Secure; Path={REFRESH_PATH}; Max-Age={}; SameSite=Strict",
            self.raw, self.max_age
        )
    }
}

/// `Set-Cookie` value that deletes the refresh cookie.
pub(crate) fn clear_cookie() -> String {
    format!("{REFRESH_COOKIE}=; HttpOnly; Secure; Path={REFRESH_PATH}; Max-Age=0; SameSite=Strict")
}

pub(crate) enum Refresh {
    /// New session and the successor token.
    Rotated {
        session_id: String,
        token: DeviceToken,
    },
    /// Concurrent use within [`GRACE`]: a new session, the cookie set by the winner stays.
    Grace {
        session_id: String,
    },
    Rejected,
}

/// One remembered device of a user, for `/security`.
pub(crate) struct DeviceLine {
    pub family_id: String,
    pub label: String,
    pub last_used: DateTime<Utc>,
    pub expires: DateTime<Utc>,
}

/// A family id as issued (43 base64url characters); anything else is not looked up.
pub(crate) fn is_family_id(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Printable, bounded label from the `User-Agent` (shown escaped in `/security`).
fn label(user_agent: &str) -> String {
    user_agent
        .chars()
        .filter(|ch| !ch.is_control())
        .take(LABEL_MAX)
        .collect::<String>()
        .trim()
        .to_owned()
}

fn new_raw() -> Result<String, AppError> {
    crypto::random_token().map_err(|_| AppError::message("entropy failed"))
}

fn seconds_between(now: DateTime<Utc>, at: DateTime<Utc>) -> i64 {
    (at - now).num_seconds().max(0)
}

/// Starts a family after a full sign-in (password and second factor).
pub(crate) async fn issue(
    pool: &PgPool,
    user_id: i64,
    session_hash: &str,
    user_agent: &str,
    ip: &str,
) -> Result<DeviceToken, AppError> {
    let raw = new_raw()?;
    let family = new_raw()?;
    let now = Utc::now();
    let family_expires = now + ABSOLUTE;
    let expires = (now + SLIDING).min(family_expires);
    sqlx::query(
        "INSERT INTO device_tokens
             (user_id, family_id, token_hash, label, ip, session_hash, expires_at, family_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(user_id)
    .bind(&family)
    .bind(sha256_hex(&raw))
    .bind(label(user_agent))
    .bind(ip)
    .bind(session_hash)
    .bind(expires)
    .bind(family_expires)
    .execute(pool)
    .await?;
    identity::audit(pool, Some(user_id), "device.remember", "ok", "{}").await;
    Ok(DeviceToken {
        raw,
        max_age: seconds_between(now, expires),
    })
}

#[derive(sqlx::FromRow)]
struct TokenRow {
    id: i64,
    user_id: i64,
    family_id: String,
    label: String,
    expires_at: DateTime<Utc>,
    family_expires_at: DateTime<Utc>,
    replaced_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
    ready: bool,
}

/// Trades a refresh token for a new session, rotating it.
///
/// The row is locked (`FOR UPDATE`), so two racing refreshes serialise: the
/// second one sees the token replaced and falls into [`GRACE`].
pub(crate) async fn refresh(
    pool: &PgPool,
    raw: &str,
    ip: &str,
    totp_required: bool,
) -> Result<Refresh, AppError> {
    if raw.is_empty() {
        return Ok(Refresh::Rejected);
    }
    let mut tx = pool.begin().await?;
    let row = sqlx::query_as::<_, TokenRow>(
        "SELECT d.id, d.user_id, d.family_id, d.label, d.expires_at, d.family_expires_at,
                d.replaced_at, d.revoked_at,
                (NOT u.must_change_password AND (u.totp_enabled OR NOT $2)) AS ready
         FROM device_tokens d
         JOIN users u ON u.id = d.user_id
         WHERE d.token_hash = $1
         FOR UPDATE OF d",
    )
    .bind(sha256_hex(raw))
    .bind(totp_required)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        return Ok(Refresh::Rejected);
    };
    let now = Utc::now();
    if row.revoked_at.is_some() {
        return Ok(Refresh::Rejected);
    }
    if let Some(replaced_at) = row.replaced_at {
        if now - replaced_at <= GRACE && row.ready && family_live(&mut tx, &row.family_id).await? {
            let issued = identity::insert_session(&mut *tx, row.user_id, ip).await?;
            tx.commit().await?;
            return Ok(Refresh::Grace {
                session_id: issued.id,
            });
        }
        revoke_family_in(&mut tx, &row.family_id).await?;
        tx.commit().await?;
        identity::audit(pool, Some(row.user_id), "device.reuse", "revoked", "{}").await;
        return Ok(Refresh::Rejected);
    }
    if row.expires_at <= now || row.family_expires_at <= now || !row.ready {
        revoke_family_in(&mut tx, &row.family_id).await?;
        tx.commit().await?;
        identity::audit(pool, Some(row.user_id), "device.refresh", "expired", "{}").await;
        return Ok(Refresh::Rejected);
    }
    let issued = identity::insert_session(&mut *tx, row.user_id, ip).await?;
    let next = new_raw()?;
    let expires = (now + SLIDING).min(row.family_expires_at);
    let (next_id,): (i64,) = sqlx::query_as(
        "INSERT INTO device_tokens
             (user_id, family_id, token_hash, label, ip, session_hash, expires_at, family_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id",
    )
    .bind(row.user_id)
    .bind(&row.family_id)
    .bind(sha256_hex(&next))
    .bind(&row.label)
    .bind(ip)
    .bind(sha256_hex(&issued.id))
    .bind(expires)
    .bind(row.family_expires_at)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE device_tokens SET replaced_at = now(), replaced_by = $2 WHERE id = $1")
        .bind(row.id)
        .bind(next_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Refresh::Rotated {
        session_id: issued.id,
        token: DeviceToken {
            raw: next,
            max_age: seconds_between(now, expires),
        },
    })
}

/// The family still has a usable head (not revoked, not expired).
async fn family_live(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    family_id: &str,
) -> Result<bool, AppError> {
    let (live,): (bool,) = sqlx::query_as(
        "SELECT EXISTS (
             SELECT 1 FROM device_tokens
             WHERE family_id = $1 AND replaced_at IS NULL AND revoked_at IS NULL
               AND expires_at > now() AND family_expires_at > now())",
    )
    .bind(family_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(live)
}

/// Revokes every row of the family and the sessions those rows issued.
async fn revoke_family_in(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    family_id: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE sessions SET revoked_at = now()
         WHERE revoked_at IS NULL
           AND id_hash IN (SELECT session_hash FROM device_tokens
                           WHERE family_id = $1 AND session_hash IS NOT NULL)",
    )
    .bind(family_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "UPDATE device_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL",
    )
    .bind(family_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Forgets one of the actor's devices from `/security`, and ends the sessions
/// it opened. Returns false when the family is someone else's or does not exist.
pub(crate) async fn revoke_family(
    pool: &PgPool,
    actor: i64,
    family_id: &str,
) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    let owned: (bool,) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM device_tokens
                        WHERE family_id = $1 AND user_id = $2 AND revoked_at IS NULL)",
    )
    .bind(family_id)
    .bind(actor)
    .fetch_one(&mut *tx)
    .await?;
    if !owned.0 {
        return Ok(false);
    }
    revoke_family_in(&mut tx, family_id).await?;
    tx.commit().await?;
    identity::audit(pool, Some(actor), "device.revoke", "ok", "{}").await;
    Ok(true)
}

/// Signing out of a session forgets the device that session came from, and
/// every session that device opened.
pub(crate) async fn revoke_for_session(pool: &PgPool, session_hash: &str) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    let families: Vec<(String,)> =
        sqlx::query_as("SELECT DISTINCT family_id FROM device_tokens WHERE session_hash = $1")
            .bind(session_hash)
            .fetch_all(&mut *tx)
            .await?;
    for (family,) in families {
        revoke_family_in(&mut tx, &family).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Forgets every device of a user (password or second factor changed) and ends
/// the sessions they opened, except `keep_session` (the session that asked, so
/// the page that follows the change still works).
pub(crate) async fn revoke_user(
    pool: &PgPool,
    user_id: i64,
    reason: &str,
    keep_session: Option<&str>,
) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE sessions SET revoked_at = now()
         WHERE revoked_at IS NULL AND id_hash IS DISTINCT FROM $2
           AND id_hash IN (SELECT session_hash FROM device_tokens
                           WHERE user_id = $1 AND session_hash IS NOT NULL)",
    )
    .bind(user_id)
    .bind(keep_session)
    .execute(&mut *tx)
    .await?;
    let done = sqlx::query(
        "UPDATE device_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if done.rows_affected() > 0 {
        let detail = serde_json::json!({ "reason": reason }).to_string();
        identity::audit(pool, Some(user_id), "device.revoke_all", "ok", &detail).await;
    }
    Ok(())
}

/// Live devices of a user, one line per family (its current token).
pub(crate) async fn list(pool: &PgPool, user_id: i64) -> Result<Vec<DeviceLine>, AppError> {
    let rows = sqlx::query_as::<_, (String, String, DateTime<Utc>, DateTime<Utc>)>(
        "SELECT family_id, label, created_at, LEAST(expires_at, family_expires_at)
         FROM device_tokens
         WHERE user_id = $1 AND replaced_at IS NULL AND revoked_at IS NULL
           AND expires_at > now() AND family_expires_at > now()
         ORDER BY created_at DESC
         LIMIT 50",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(family_id, label, last_used, expires)| DeviceLine {
            family_id,
            label,
            last_used,
            expires,
        })
        .collect())
}

/// Deletes families without a usable token. Live families keep their
/// replaced rows: those are what detects a copied cookie.
pub(crate) async fn purge(pool: &PgPool) -> Result<u64, AppError> {
    let done = sqlx::query(
        "DELETE FROM device_tokens d
         WHERE NOT EXISTS (
             SELECT 1 FROM device_tokens head
             WHERE head.family_id = d.family_id AND head.replaced_at IS NULL
               AND head.revoked_at IS NULL
               AND head.expires_at > now() AND head.family_expires_at > now())",
    )
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::{
        Refresh, clear_cookie, issue, list, purge, refresh, revoke_family, revoke_for_session,
        revoke_user,
    };
    use crate::crypto::sha256_hex;
    use crate::test_util::TestDb;

    async fn user(db: &TestDb) -> i64 {
        let (id,): (i64,) = sqlx::query_as(
            "INSERT INTO users (username, password_hash, role, totp_enabled)
             VALUES ('jean', 'x', 'admin', true) RETURNING id",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        id
    }

    fn raw(token: &super::DeviceToken) -> String {
        token.raw.clone()
    }

    async fn family_revoked(db: &TestDb, family: &str) -> bool {
        let (live,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM device_tokens WHERE family_id = $1 AND revoked_at IS NULL",
        )
        .bind(family)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        live == 0
    }

    async fn family_of(db: &TestDb, raw: &str) -> String {
        let (family,): (String,) =
            sqlx::query_as("SELECT family_id FROM device_tokens WHERE token_hash = $1")
                .bind(sha256_hex(raw))
                .fetch_one(&db.pool)
                .await
                .unwrap();
        family
    }

    fn rotated(outcome: Refresh) -> (String, String) {
        match outcome {
            Refresh::Rotated { session_id, token } => (session_id, raw(&token)),
            Refresh::Grace { .. } => panic!("expected a rotation, got grace"),
            Refresh::Rejected => panic!("expected a rotation, got rejected"),
        }
    }

    #[test]
    fn refresh_cookie_is_secure_http_only_strict_and_scoped_to_the_refresh_path() {
        let token = super::DeviceToken {
            raw: "abc".to_owned(),
            max_age: 2_592_000,
        };
        assert_eq!(
            token.cookie(),
            "__Secure-tl_refresh=abc; HttpOnly; Secure; Path=/api/v1/auth/refresh; Max-Age=2592000; SameSite=Strict"
        );
        assert_eq!(
            clear_cookie(),
            "__Secure-tl_refresh=; HttpOnly; Secure; Path=/api/v1/auth/refresh; Max-Age=0; SameSite=Strict"
        );
        assert_eq!(format!("{token:?}"), "DeviceToken(<redacted>)");
    }

    #[tokio::test]
    async fn issued_token_is_random_hashed_and_lasts_thirty_days() {
        let Some(db) = TestDb::migrated("dev-issue").await else {
            return;
        };
        let id = user(&db).await;
        let token = issue(&db.pool, id, "sess", "Mozilla/5.0 (Android)", "10.0.0.1")
            .await
            .unwrap();
        let other = issue(&db.pool, id, "sess2", "", "10.0.0.1").await.unwrap();
        assert_ne!(raw(&token), raw(&other));
        assert!(raw(&token).len() >= 43, "256 bits in base64url");
        assert_eq!(token.max_age, 30 * 86_400);
        let (hash, label, session): (String, String, Option<String>) = sqlx::query_as(
            "SELECT token_hash, label, session_hash FROM device_tokens WHERE token_hash = $1",
        )
        .bind(sha256_hex(&raw(&token)))
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_ne!(hash, raw(&token));
        assert_eq!(label, "Mozilla/5.0 (Android)");
        assert_eq!(session.as_deref(), Some("sess"));
        let (absolute,): (bool,) = sqlx::query_as(
            "SELECT family_expires_at BETWEEN now() + interval '89 days' AND now() + interval '91 days'
             FROM device_tokens WHERE token_hash = $1",
        )
        .bind(sha256_hex(&raw(&token)))
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(absolute);
    }

    #[tokio::test]
    async fn refresh_rotates_and_issues_a_session_linked_to_the_successor() {
        let Some(db) = TestDb::migrated("dev-rotate").await else {
            return;
        };
        let id = user(&db).await;
        let first = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        let (session, second) = rotated(refresh(&db.pool, &first, "ip", true).await.unwrap());
        assert_ne!(first, second);
        assert_eq!(family_of(&db, &first).await, family_of(&db, &second).await);
        let (replaced,): (bool,) = sqlx::query_as(
            "SELECT replaced_by = (SELECT id FROM device_tokens WHERE token_hash = $2)
             FROM device_tokens WHERE token_hash = $1",
        )
        .bind(sha256_hex(&first))
        .bind(sha256_hex(&second))
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(replaced);
        let loaded = crate::identity::load_session(&db.pool, &session, true)
            .await
            .unwrap();
        assert_eq!(loaded.map(|p| p.user_id), Some(id));
        let (linked,): (Option<String>,) =
            sqlx::query_as("SELECT session_hash FROM device_tokens WHERE token_hash = $1")
                .bind(sha256_hex(&second))
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert_eq!(linked, Some(sha256_hex(&session)));
        let (_, third) = rotated(refresh(&db.pool, &second, "ip", true).await.unwrap());
        assert_ne!(third, second);
    }

    #[tokio::test]
    async fn racing_refresh_within_grace_gets_a_session_without_rotating_again() {
        let Some(db) = TestDb::migrated("dev-grace").await else {
            return;
        };
        let id = user(&db).await;
        let first = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        let (_, second) = rotated(refresh(&db.pool, &first, "ip", true).await.unwrap());
        let Refresh::Grace { session_id } = refresh(&db.pool, &first, "ip", true).await.unwrap()
        else {
            panic!("expected grace");
        };
        assert!(
            crate::identity::load_session(&db.pool, &session_id, true)
                .await
                .unwrap()
                .is_some()
        );
        assert!(!family_revoked(&db, &family_of(&db, &first).await).await);
        rotated(refresh(&db.pool, &second, "ip", true).await.unwrap());
    }

    #[tokio::test]
    async fn reuse_after_grace_revokes_the_family_and_its_sessions() {
        let Some(db) = TestDb::migrated("dev-reuse").await else {
            return;
        };
        let id = user(&db).await;
        let first = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        let (session, second) = rotated(refresh(&db.pool, &first, "ip", true).await.unwrap());
        sqlx::query("UPDATE device_tokens SET replaced_at = now() - interval '1 minute' WHERE token_hash = $1")
            .bind(sha256_hex(&first))
            .execute(&db.pool)
            .await
            .unwrap();
        assert!(matches!(
            refresh(&db.pool, &first, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
        assert!(family_revoked(&db, &family_of(&db, &first).await).await);
        assert!(matches!(
            refresh(&db.pool, &second, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
        assert!(
            crate::identity::load_session(&db.pool, &session, true)
                .await
                .unwrap()
                .is_none()
        );
        let (audited,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM audit_log WHERE action = 'device.reuse' AND actor_user_id = $1",
        )
        .bind(id)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(audited, 1);
    }

    #[tokio::test]
    async fn sliding_expiry_rejects_an_unused_token() {
        let Some(db) = TestDb::migrated("dev-sliding").await else {
            return;
        };
        let id = user(&db).await;
        let token = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        sqlx::query("UPDATE device_tokens SET expires_at = now() - interval '1 second'")
            .execute(&db.pool)
            .await
            .unwrap();
        assert!(matches!(
            refresh(&db.pool, &token, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
    }

    #[tokio::test]
    async fn absolute_expiry_caps_rotation_and_then_rejects() {
        let Some(db) = TestDb::migrated("dev-absolute").await else {
            return;
        };
        let id = user(&db).await;
        let first = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        sqlx::query(
            "UPDATE device_tokens SET expires_at = now() + interval '1 day',
                                      family_expires_at = now() + interval '1 day'",
        )
        .execute(&db.pool)
        .await
        .unwrap();
        let Refresh::Rotated { token, .. } = refresh(&db.pool, &first, "ip", true).await.unwrap()
        else {
            panic!("expected rotation");
        };
        assert!(token.max_age <= 86_400, "{}", token.max_age);
        let second = raw(&token);
        sqlx::query(
            "UPDATE device_tokens SET expires_at = now() - interval '1 second',
                                      family_expires_at = now() - interval '1 second'",
        )
        .execute(&db.pool)
        .await
        .unwrap();
        assert!(matches!(
            refresh(&db.pool, &second, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
    }

    #[tokio::test]
    async fn unknown_empty_and_revoked_tokens_are_rejected() {
        let Some(db) = TestDb::migrated("dev-revoked").await else {
            return;
        };
        let id = user(&db).await;
        assert!(matches!(
            refresh(&db.pool, "", "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
        assert!(matches!(
            refresh(&db.pool, "nope", "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
        let token = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        let family = family_of(&db, &token).await;
        assert!(revoke_family(&db.pool, id, &family).await.unwrap());
        assert!(matches!(
            refresh(&db.pool, &token, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
    }

    #[tokio::test]
    async fn a_user_cannot_revoke_someone_elses_device() {
        let Some(db) = TestDb::migrated("dev-owner").await else {
            return;
        };
        let id = user(&db).await;
        let (other,): (i64,) = sqlx::query_as(
            "INSERT INTO users (username, password_hash, role) VALUES ('other', 'x', 'user') RETURNING id",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let token = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        let family = family_of(&db, &token).await;
        assert!(super::is_family_id(&family));
        assert!(!super::is_family_id("../etc"));
        assert!(!revoke_family(&db.pool, other, &family).await.unwrap());
        assert!(!family_revoked(&db, &family).await);
        assert!(revoke_family(&db.pool, id, &family).await.unwrap());
        assert!(family_revoked(&db, &family).await);
    }

    #[tokio::test]
    async fn signing_out_of_the_session_revokes_its_device() {
        let Some(db) = TestDb::migrated("dev-logout").await else {
            return;
        };
        let id = user(&db).await;
        let token = raw(&issue(&db.pool, id, "session-hash", "ua", "ip")
            .await
            .unwrap());
        let kept = raw(&issue(&db.pool, id, "other-hash", "ua", "ip").await.unwrap());
        revoke_for_session(&db.pool, "session-hash").await.unwrap();
        assert!(matches!(
            refresh(&db.pool, &token, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
        rotated(refresh(&db.pool, &kept, "ip", true).await.unwrap());
    }

    #[tokio::test]
    async fn revoking_a_user_ends_every_device_and_lists_none() {
        let Some(db) = TestDb::migrated("dev-user").await else {
            return;
        };
        let id = user(&db).await;
        let a = raw(&issue(&db.pool, id, "a", "Phone", "ip").await.unwrap());
        let b = raw(&issue(&db.pool, id, "b", "Laptop", "ip").await.unwrap());
        rotated(refresh(&db.pool, &a, "ip", true).await.unwrap());
        let lines = list(&db.pool, id).await.unwrap();
        assert_eq!(lines.len(), 2, "one line per device, not per rotation");
        revoke_user(&db.pool, id, "password.change", None)
            .await
            .unwrap();
        assert!(list(&db.pool, id).await.unwrap().is_empty());
        assert!(matches!(
            refresh(&db.pool, &b, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
    }

    async fn session_for(db: &TestDb, user_id: i64) -> (String, String) {
        let issued = crate::identity::insert_session(&db.pool, user_id, "ip")
            .await
            .unwrap();
        let hash = sha256_hex(&issued.id);
        (issued.id, hash)
    }

    async fn session_alive(db: &TestDb, raw_session: &str) -> bool {
        crate::identity::load_session(&db.pool, raw_session, true)
            .await
            .unwrap()
            .is_some()
    }

    #[tokio::test]
    async fn forgetting_a_device_ends_the_sessions_it_opened_but_not_others() {
        let Some(db) = TestDb::migrated("dev-forget-sessions").await else {
            return;
        };
        let id = user(&db).await;
        let (first, first_hash) = session_for(&db, id).await;
        let token = raw(&issue(&db.pool, id, &first_hash, "ua", "ip").await.unwrap());
        let (second, _) = {
            let (session, _) = rotated(refresh(&db.pool, &token, "ip", true).await.unwrap());
            let hash = sha256_hex(&session);
            (session, hash)
        };
        let (other, other_hash) = session_for(&db, id).await;
        let unrelated = raw(&issue(&db.pool, id, &other_hash, "ua", "ip").await.unwrap());
        let family = family_of(&db, &token).await;
        assert!(revoke_family(&db.pool, id, &family).await.unwrap());
        assert!(!session_alive(&db, &first).await, "first sign-in session");
        assert!(!session_alive(&db, &second).await, "refreshed session");
        assert!(
            session_alive(&db, &other).await,
            "another device keeps its session"
        );
        rotated(refresh(&db.pool, &unrelated, "ip", true).await.unwrap());
    }

    #[tokio::test]
    async fn forgetting_another_users_device_leaves_its_session_alone() {
        let Some(db) = TestDb::migrated("dev-forget-foreign").await else {
            return;
        };
        let id = user(&db).await;
        let (other,): (i64,) = sqlx::query_as(
            "INSERT INTO users (username, password_hash, role) VALUES ('other', 'x', 'user') RETURNING id",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let (session, hash) = session_for(&db, id).await;
        let token = raw(&issue(&db.pool, id, &hash, "ua", "ip").await.unwrap());
        let family = family_of(&db, &token).await;
        assert!(!revoke_family(&db.pool, other, &family).await.unwrap());
        assert!(session_alive(&db, &session).await);
    }

    #[tokio::test]
    async fn revoking_a_user_ends_the_sessions_every_device_opened() {
        let Some(db) = TestDb::migrated("dev-user-sessions").await else {
            return;
        };
        let id = user(&db).await;
        let (phone, phone_hash) = session_for(&db, id).await;
        let (laptop, laptop_hash) = session_for(&db, id).await;
        let (plain, _) = session_for(&db, id).await;
        let token = raw(&issue(&db.pool, id, &phone_hash, "Phone", "ip")
            .await
            .unwrap());
        issue(&db.pool, id, &laptop_hash, "Laptop", "ip")
            .await
            .unwrap();
        let (refreshed, _) = rotated(refresh(&db.pool, &token, "ip", true).await.unwrap());
        revoke_user(&db.pool, id, "password.change", None)
            .await
            .unwrap();
        for (name, session) in [
            ("phone", &phone),
            ("laptop", &laptop),
            ("refreshed", &refreshed),
        ] {
            assert!(!session_alive(&db, session).await, "{name}");
        }
        assert!(
            session_alive(&db, &plain).await,
            "a session no device opened is not touched"
        );
    }

    #[tokio::test]
    async fn revoking_a_user_can_keep_the_session_that_asked() {
        let Some(db) = TestDb::migrated("dev-user-keep").await else {
            return;
        };
        let id = user(&db).await;
        let (current, current_hash) = session_for(&db, id).await;
        let (other, other_hash) = session_for(&db, id).await;
        issue(&db.pool, id, &current_hash, "Phone", "ip")
            .await
            .unwrap();
        issue(&db.pool, id, &other_hash, "Laptop", "ip")
            .await
            .unwrap();
        revoke_user(&db.pool, id, "2fa.confirm", Some(&current_hash))
            .await
            .unwrap();
        assert!(session_alive(&db, &current).await);
        assert!(!session_alive(&db, &other).await);
        assert!(
            list(&db.pool, id).await.unwrap().is_empty(),
            "devices are forgotten either way"
        );
    }

    #[tokio::test]
    async fn signing_out_ends_every_session_of_the_device() {
        let Some(db) = TestDb::migrated("dev-logout-sessions").await else {
            return;
        };
        let id = user(&db).await;
        let (first, first_hash) = session_for(&db, id).await;
        let token = raw(&issue(&db.pool, id, &first_hash, "ua", "ip").await.unwrap());
        let (second, second_hash) = {
            let (session, _) = rotated(refresh(&db.pool, &token, "ip", true).await.unwrap());
            let hash = sha256_hex(&session);
            (session, hash)
        };
        revoke_for_session(&db.pool, &second_hash).await.unwrap();
        assert!(!session_alive(&db, &first).await);
        assert!(!session_alive(&db, &second).await);
    }

    #[tokio::test]
    async fn replaced_by_is_indexed_for_the_self_reference() {
        let Some(db) = TestDb::migrated("dev-replaced-idx").await else {
            return;
        };
        let (definition,): (String,) = sqlx::query_as(
            "SELECT indexdef FROM pg_indexes
             WHERE tablename = 'device_tokens' AND indexname = 'device_tokens_replaced_by_idx'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(definition.contains("(replaced_by)"), "{definition}");
        assert!(
            definition.contains("replaced_by IS NOT NULL"),
            "{definition}"
        );
    }

    #[tokio::test]
    async fn a_user_who_must_finish_setup_cannot_refresh() {
        let Some(db) = TestDb::migrated("dev-setup").await else {
            return;
        };
        let id = user(&db).await;
        let token = raw(&issue(&db.pool, id, "s0", "ua", "ip").await.unwrap());
        sqlx::query("UPDATE users SET totp_enabled = false")
            .execute(&db.pool)
            .await
            .unwrap();
        assert!(matches!(
            refresh(&db.pool, &token, "ip", true).await.unwrap(),
            Refresh::Rejected
        ));
    }

    #[tokio::test]
    async fn purge_drops_dead_families_and_keeps_live_ones() {
        let Some(db) = TestDb::migrated("dev-purge").await else {
            return;
        };
        let id = user(&db).await;
        let live = raw(&issue(&db.pool, id, "a", "ua", "ip").await.unwrap());
        let dead = raw(&issue(&db.pool, id, "b", "ua", "ip").await.unwrap());
        rotated(refresh(&db.pool, &live, "ip", true).await.unwrap());
        sqlx::query("UPDATE device_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = $1")
            .bind(sha256_hex(&dead))
            .execute(&db.pool)
            .await
            .unwrap();
        let revoked = raw(&issue(&db.pool, id, "c", "ua", "ip").await.unwrap());
        revoke_family(&db.pool, id, &family_of(&db, &revoked).await)
            .await
            .unwrap();
        assert_eq!(purge(&db.pool).await.unwrap(), 2);
        let (left,): (i64,) = sqlx::query_as("SELECT count(*) FROM device_tokens")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(
            left, 2,
            "the live family keeps its replaced row for reuse detection"
        );
    }
}
