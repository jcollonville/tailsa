// SPDX-License-Identifier: AGPL-3.0-only

//! First-run setup wizard.
//!
//! The logger starts with only `DATABASE_URL`. When the Tesla application settings
//! or the first account are missing, it serves a small JSON setup API instead of
//! the normal API. Tailsa drives the wizard. The API is protected by a one-time
//! setup code printed in the logs, so a stranger who reaches the URL first cannot
//! claim the server. Answers are stored in the `installation` table (the client
//! secret sealed with the encryption key); environment variables with the same
//! names still win. Once saved, the normal server starts in the same process.

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Notify};
use utoipa::ToSchema;

use crate::crypto::{self, EncryptionKey};
use crate::error::AppError;
use crate::http::ErrorBody;

/// Tesla settings the wizard can provide. All four are needed to start.
const TESLA_KEYS: [&str; 4] = [
    "TESLA_CLIENT_ID",
    "TESLA_CLIENT_SECRET",
    "TESLA_DOMAIN",
    "TESLA_FLEET_AUDIENCE",
];
const SECRET_KEYS: [&str; 1] = ["TESLA_CLIENT_SECRET"];

fn present(map: &BTreeMap<String, String>, key: &str) -> bool {
    map.get(key).is_some_and(|value| !value.trim().is_empty())
}

/// Adds stored wizard answers to `map` for keys the environment does not set.
pub(crate) async fn merge_stored(
    pool: &PgPool,
    key: &EncryptionKey,
    map: &mut BTreeMap<String, String>,
) -> Result<(), AppError> {
    let rows: Vec<(String, String, Option<Vec<u8>>)> =
        sqlx::query_as("SELECT key, value, sealed FROM installation")
            .fetch_all(pool)
            .await?;
    for (name, value, sealed) in rows {
        if present(map, &name) {
            continue;
        }
        let value = match sealed {
            Some(sealed) => {
                let plain = crypto::open_payload_with(&sealed, Some(key)).map_err(|_| {
                    AppError::message(format!(
                        "{name} from the setup wizard cannot be decrypted; was secret.key replaced?"
                    ))
                })?;
                String::from_utf8(plain)
                    .map_err(|_| AppError::message(format!("{name} is not valid text")))?
            }
            None => value,
        };
        map.insert(name, value);
    }
    Ok(())
}

/// What the wizard still has to ask for.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, ToSchema)]
pub(crate) struct Needs {
    pub tesla: bool,
    pub admin: bool,
    /// `TESLA_DOMAIN` already set (environment or earlier answer): not asked again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
}

impl Needs {
    pub(crate) fn any(&self) -> bool {
        self.tesla || self.admin
    }
}

pub(crate) async fn needs(
    pool: &PgPool,
    map: &BTreeMap<String, String>,
) -> Result<Needs, AppError> {
    let tesla = TESLA_KEYS.iter().any(|key| !present(map, key));
    let (users,): (i64,) = sqlx::query_as("SELECT count(*) FROM users")
        .fetch_one(pool)
        .await?;
    let admin = users == 0 && !present(map, "TAILSA_ADMIN_PASSWORD");
    let domain = map
        .get("TESLA_DOMAIN")
        .map(|domain| domain.trim().to_owned())
        .filter(|domain| !domain.is_empty());
    Ok(Needs {
        tesla,
        admin,
        domain,
    })
}

async fn store(
    pool: &PgPool,
    key: &EncryptionKey,
    values: &[(&str, String)],
) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    for (name, value) in values {
        let (plain, sealed) = if SECRET_KEYS.contains(name) {
            let sealed =
                crypto::seal(key.primary(), value.as_bytes()).map_err(AppError::message)?;
            (String::new(), Some(sealed))
        } else {
            (value.clone(), None)
        };
        sqlx::query(
            "INSERT INTO installation (key, value, sealed) VALUES ($1, $2, $3)
             ON CONFLICT (key) DO UPDATE
             SET value = EXCLUDED.value, sealed = EXCLUDED.sealed, updated_at = now()",
        )
        .bind(name)
        .bind(plain)
        .bind(sealed)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) fn audience_for(region: &str) -> Option<&'static str> {
    match region {
        "eu" => Some("https://fleet-api.prd.eu.vn.cloud.tesla.com"),
        "na" => Some("https://fleet-api.prd.na.vn.cloud.tesla.com"),
        "cn" => Some("https://fleet-api.prd.cn.vn.cloud.tesla.cn"),
        _ => None,
    }
}

/// A bare host name: letters, digits, dots and dashes, with at least one dot.
pub(crate) fn valid_domain(domain: &str) -> bool {
    (4..=253).contains(&domain.len())
        && domain.contains('.')
        && !domain.starts_with(['.', '-'])
        && !domain.ends_with(['.', '-'])
        && domain
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

pub(crate) struct Wizard {
    pool: PgPool,
    key: EncryptionKey,
    code: String,
    needs: Needs,
    done: Notify,
    /// Serializes submissions and counts wrong codes.
    attempts: Mutex<u32>,
}

#[derive(Deserialize, Default, ToSchema)]
pub(crate) struct SetupForm {
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub client_secret: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub password_again: String,
}

/// Serves the setup JSON API on `listen` until completed.
pub(crate) async fn run(
    listen: SocketAddr,
    pool: PgPool,
    key: EncryptionKey,
    needs: Needs,
    public_key_pem: String,
) -> Result<(), AppError> {
    let code = std::env::var("TESLA_SETUP_CODE")
        .ok()
        .filter(|code| code.trim().len() >= 12)
        .map_or_else(setup_code, |code| Ok(code.trim().to_owned()))?;
    // eprintln: always visible under a debugger / IDE capture; tracing alone is easy to miss.
    eprintln!("setup required: listening on http://{listen}/api/v1/setup");
    eprintln!("setup_code={code}  (open Tailsa and enter this code)");
    tracing::warn!(
        %listen,
        setup_code = %code,
        "setup required: open Tailsa in a browser and enter this setup code"
    );
    let wizard = Arc::new(Wizard {
        pool,
        key,
        code,
        needs,
        done: Notify::new(),
        attempts: Mutex::new(0),
    });
    let public_key = Arc::new(public_key_pem);
    let router = router(Arc::clone(&wizard), public_key);
    let listener = TcpListener::bind(listen).await?;
    let finished = Arc::clone(&wizard);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move { finished.done.notified().await })
        .await
        .map_err(|err| AppError::message(err.to_string()))?;
    tracing::info!("setup complete; starting the logger");
    Ok(())
}

fn router(wizard: Arc<Wizard>, public_key: Arc<String>) -> Router {
    Router::new()
        .route("/api/v1/setup", get(setup_status).post(setup_submit))
        .route("/healthz", get(|| async { "setup" }))
        .route(
            "/.well-known/appspecific/com.tesla.3p.public-key.pem",
            get(move || {
                let pem = Arc::clone(&public_key);
                async move {
                    (
                        [(
                            header::CONTENT_TYPE,
                            "application/x-pem-file; charset=utf-8",
                        )],
                        pem.as_str().to_owned(),
                    )
                }
            }),
        )
        .fallback(|| async { (StatusCode::NOT_FOUND, "not found") })
        .with_state(wizard)
}

#[utoipa::path(
    get,
    path = "/api/v1/setup",
    tag = "setup",
    responses(
        (status = 200, description = "What the first-run wizard still needs", body = Needs),
        (status = 404, description = "Setup already finished; the normal API is running")
    )
)]
pub(crate) async fn setup_status(State(wizard): State<Arc<Wizard>>) -> Json<Needs> {
    Json(wizard.needs.clone())
}

#[utoipa::path(
    post,
    path = "/api/v1/setup",
    tag = "setup",
    request_body = SetupForm,
    responses(
        (status = 204, description = "Setup saved; the process continues with the new configuration (no restart)"),
        (status = 422, description = "Wrong code or invalid fields", body = ErrorBody),
        (status = 429, description = "Too many wrong setup codes", body = ErrorBody)
    )
)]
pub(crate) async fn setup_submit(
    State(wizard): State<Arc<Wizard>>,
    Json(form): Json<SetupForm>,
) -> Response {
    let mut attempts = wizard.attempts.lock().await;
    if *attempts >= 20 {
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            "too many attempts; restart the container for a new code",
        );
    }
    let expected = normalized_code(&wizard.code);
    if !crypto::constant_time_eq(normalized_code(&form.code).as_bytes(), expected.as_bytes()) {
        *attempts += 1;
        tracing::warn!(attempts = *attempts, "setup: wrong setup code");
        // Free the lock before the delay: it must not queue the administrator.
        drop(attempts);
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "wrong setup code; it is shown in the server logs on the setup required line",
        );
    }
    match apply(&wizard, &form).await {
        Ok(()) => {
            wizard.done.notify_one();
            StatusCode::NO_CONTENT.into_response()
        }
        Err(Invalid(message)) => json_error(StatusCode::UNPROCESSABLE_ENTITY, message),
    }
}

fn json_error(status: StatusCode, error: &'static str) -> Response {
    (
        status,
        Json(ErrorBody {
            error: error.into(),
        }),
    )
        .into_response()
}

fn setup_code() -> Result<String, AppError> {
    // 80 bits, grouped for reading from a log line: XXXX-XXXX-XXXX-XXXX-XXXX.
    let raw = hex::encode(crypto::random_bytes::<10>()?).to_uppercase();
    Ok(raw
        .as_bytes()
        .chunks(4)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-"))
}

fn normalized_code(code: &str) -> String {
    code.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// A refusal with an English message for the JSON API (Tailsa translates).
struct Invalid(&'static str);

async fn apply(wizard: &Wizard, form: &SetupForm) -> Result<(), Invalid> {
    let mut values = Vec::new();
    if wizard.needs.tesla {
        let domain = wizard
            .needs
            .domain
            .clone()
            .unwrap_or_else(|| form.domain.trim().to_ascii_lowercase());
        if !valid_domain(&domain) {
            return Err(Invalid(
                "invalid domain name: enter the name only, for example tesla.example.com",
            ));
        }
        let Some(audience) = audience_for(form.region.trim()) else {
            return Err(Invalid("choose the region of the Tesla account"));
        };
        let client_id = form.client_id.trim();
        let client_secret = form.client_secret.trim();
        if client_id.is_empty()
            || client_id.len() > 200
            || client_secret.is_empty()
            || client_secret.len() > 500
        {
            return Err(Invalid("the Tesla application ID and secret are required"));
        }
        values.push(("TESLA_DOMAIN", domain.clone()));
        values.push(("TESLA_FLEET_AUDIENCE", audience.to_owned()));
        values.push(("TESLA_CLIENT_ID", client_id.to_owned()));
        values.push(("TESLA_CLIENT_SECRET", client_secret.to_owned()));
    }
    let admin = if wizard.needs.admin {
        let username = form.username.trim();
        let valid_name = (2..=64).contains(&username.len())
            && username
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
        if !valid_name {
            return Err(Invalid(
                "user name: 2 to 64 letters, digits, dots, hyphens or underscores",
            ));
        }
        if form.password.chars().count() < 12 {
            return Err(Invalid("password must have at least 12 characters"));
        }
        if form.password != form.password_again {
            return Err(Invalid("passwords do not match"));
        }
        Some((username.to_owned(), form.password.clone()))
    } else {
        None
    };
    if !values.is_empty() {
        store(&wizard.pool, &wizard.key, &values).await.map_err(|err| {
            tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "setup: saving failed");
            Invalid("could not save: see the server logs")
        })?;
    }
    if let Some((username, password)) = admin {
        crate::identity::create_first_admin(&wizard.pool, &username, &password)
            .await
            .map_err(|err| {
                tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "setup: account creation failed");
                Invalid("could not create the account: see the server logs")
            })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_wizard(pool: PgPool, needs: Needs, code: &str) -> Arc<Wizard> {
        let key = crypto::derive_encryption_key(&"ab".repeat(32)).unwrap();
        Arc::new(Wizard {
            pool,
            key,
            code: code.to_owned(),
            needs,
            done: Notify::new(),
            attempts: Mutex::new(0),
        })
    }

    #[test]
    fn domains_are_bare_host_names() {
        assert!(valid_domain("tesla.example.com"));
        assert!(!valid_domain("https://tesla.example.com"));
        assert!(!valid_domain("localhost"));
        assert!(!valid_domain("a.b/c"));
        assert!(!valid_domain("-bad.example.com"));
    }

    #[test]
    fn setup_codes_are_grouped_and_compared_loosely() {
        let code = setup_code().unwrap();
        assert_eq!(code.len(), 24);
        assert_eq!(
            normalized_code(&code.to_lowercase().replace('-', " ")),
            normalized_code(&code)
        );
    }

    #[tokio::test]
    async fn stored_answers_fill_only_what_the_environment_lacks() {
        let Some(db) = crate::test_util::TestDb::migrated("install-merge").await else {
            return;
        };
        let key = crypto::derive_encryption_key(&"ab".repeat(32)).unwrap();
        store(
            &db.pool,
            &key,
            &[
                ("TESLA_CLIENT_ID", "from-wizard".to_owned()),
                ("TESLA_CLIENT_SECRET", "wizard-secret".to_owned()),
            ],
        )
        .await
        .unwrap();
        let (value, sealed): (String, Option<Vec<u8>>) = sqlx::query_as(
            "SELECT value, sealed FROM installation WHERE key = 'TESLA_CLIENT_SECRET'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(value, "");
        assert!(!String::from_utf8_lossy(&sealed.unwrap()).contains("wizard-secret"));

        let mut map = BTreeMap::new();
        map.insert("TESLA_CLIENT_ID".to_owned(), "from-env".to_owned());
        merge_stored(&db.pool, &key, &mut map).await.unwrap();
        assert_eq!(map["TESLA_CLIENT_ID"], "from-env");
        assert_eq!(map["TESLA_CLIENT_SECRET"], "wizard-secret");

        let needs = needs(&db.pool, &map).await.unwrap();
        assert_eq!(
            needs,
            Needs {
                tesla: true,
                admin: true,
                domain: None
            }
        );
        assert!(
            crate::identity::create_first_admin(&db.pool, "jean", "a-long-password")
                .await
                .unwrap()
        );
        assert!(
            !crate::identity::create_first_admin(&db.pool, "other", "a-long-password")
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn setup_status_reports_what_is_missing() {
        let Some(db) = crate::test_util::TestDb::migrated("install-status").await else {
            return;
        };
        let wizard = test_wizard(
            db.pool.clone(),
            Needs {
                tesla: true,
                admin: true,
                domain: Some("tesla.example.com".into()),
            },
            "AAAA-BBBB-CCCC-DDDD-EEEE",
        );
        let response = router(wizard, Arc::new(String::new()))
            .oneshot(
                Request::builder()
                    .uri("/api/v1/setup")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["tesla"], true);
        assert_eq!(json["admin"], true);
        assert_eq!(json["domain"], "tesla.example.com");
    }

    #[tokio::test]
    async fn setup_rejects_a_wrong_code() {
        let Some(db) = crate::test_util::TestDb::migrated("install-wrong-code").await else {
            return;
        };
        let wizard = test_wizard(
            db.pool.clone(),
            Needs {
                tesla: false,
                admin: true,
                domain: None,
            },
            "AAAA-BBBB-CCCC-DDDD-EEEE",
        );
        let response = router(wizard, Arc::new(String::new()))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/setup")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "code": "wrong",
                            "username": "admin",
                            "password": "a-long-password",
                            "password_again": "a-long-password"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let (users,): (i64,) = sqlx::query_as("SELECT count(*) FROM users")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(users, 0);
    }

    #[tokio::test]
    async fn setup_creates_the_first_admin() {
        let Some(db) = crate::test_util::TestDb::migrated("install-admin").await else {
            return;
        };
        let wizard = test_wizard(
            db.pool.clone(),
            Needs {
                tesla: false,
                admin: true,
                domain: None,
            },
            "AAAA-BBBB-CCCC-DDDD-EEEE",
        );
        let response = router(Arc::clone(&wizard), Arc::new(String::new()))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/setup")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "code": "AAAA-BBBB-CCCC-DDDD-EEEE",
                            "username": "jean",
                            "password": "a-long-password",
                            "password_again": "a-long-password"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let (username,): (String,) =
            sqlx::query_as("SELECT username FROM users WHERE role = 'admin'")
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert_eq!(username, "jean");
    }

    #[tokio::test]
    async fn setup_stores_tesla_answers() {
        let Some(db) = crate::test_util::TestDb::migrated("install-tesla").await else {
            return;
        };
        let wizard = test_wizard(
            db.pool.clone(),
            Needs {
                tesla: true,
                admin: false,
                domain: None,
            },
            "AAAA-BBBB-CCCC-DDDD-EEEE",
        );
        let response = router(wizard, Arc::new(String::new()))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/setup")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "code": "AAAABBBBCCCCDDDDEEEE",
                            "domain": "tesla.example.com",
                            "region": "eu",
                            "client_id": "client-from-test",
                            "client_secret": "secret-from-test"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let key = crypto::derive_encryption_key(&"ab".repeat(32)).unwrap();
        let mut map = BTreeMap::new();
        merge_stored(&db.pool, &key, &mut map).await.unwrap();
        assert_eq!(map["TESLA_DOMAIN"], "tesla.example.com");
        assert_eq!(map["TESLA_CLIENT_ID"], "client-from-test");
        assert_eq!(map["TESLA_CLIENT_SECRET"], "secret-from-test");
        assert!(map["TESLA_FLEET_AUDIENCE"].contains("eu"));
    }

    #[tokio::test]
    async fn a_wrong_code_does_not_hold_the_lock_while_it_waits() {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://localhost/unused")
            .unwrap();
        let wizard = test_wizard(
            pool,
            Needs {
                tesla: false,
                admin: true,
                domain: None,
            },
            "AAAA-BBBB-CCCC-DDDD-EEEE",
        );
        let form = SetupForm {
            code: "wrong".into(),
            ..SetupForm::default()
        };
        let pending = tokio::spawn(setup_submit(State(Arc::clone(&wizard)), Json(form)));
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        // The failed attempt is counted and is still being delayed, but a later
        // submission (the legitimate administrator) is not queued behind it.
        let attempts = wizard
            .attempts
            .try_lock()
            .expect("lock must be free during the delay");
        assert_eq!(*attempts, 1);
        assert!(!pending.is_finished());
    }

    #[tokio::test]
    async fn non_api_paths_are_not_found_during_setup() {
        let Some(db) = crate::test_util::TestDb::migrated("install-no-html").await else {
            return;
        };
        let wizard = test_wizard(
            db.pool.clone(),
            Needs {
                tesla: false,
                admin: true,
                domain: None,
            },
            "AAAA-BBBB-CCCC-DDDD-EEEE",
        );
        let response = router(wizard, Arc::new(String::new()))
            .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
