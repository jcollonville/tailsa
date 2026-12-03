// SPDX-License-Identifier: AGPL-3.0-only

//! First-run setup wizard.
//!
//! The logger starts with only `DATABASE_URL`. When the Tesla application settings
//! or the first account are missing, it serves a small setup page instead of the
//! console. The page is protected by a one-time setup code printed in the logs, so
//! a stranger who reaches the URL first cannot claim the server. Answers are stored
//! in the `installation` table (the client secret sealed with the encryption key);
//! environment variables with the same names still win. Once saved, the normal
//! server starts in the same process.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Form, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use serde::Deserialize;
use sqlx::PgPool;
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Notify};

use crate::crypto::{self, EncryptionKey};
use crate::error::AppError;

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
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Needs {
    pub tesla: bool,
    pub admin: bool,
    /// `TESLA_DOMAIN` already set (environment or earlier answer): not asked again.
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
    let admin = users == 0 && !present(map, "TESLA_LOGGER_UI_PASSWORD");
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

struct Wizard {
    pool: PgPool,
    key: EncryptionKey,
    code: String,
    needs: Needs,
    done: Notify,
    /// Serializes submissions and counts wrong codes.
    attempts: Mutex<u32>,
}

#[derive(Deserialize, Default)]
struct SetupForm {
    #[serde(default)]
    code: String,
    #[serde(default)]
    domain: String,
    #[serde(default)]
    region: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    client_secret: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    password_again: String,
}

/// Serves the wizard on `listen` until it has been completed.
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
    tracing::warn!(
        %listen,
        setup_code = %code,
        "setup required: open the logger in a browser and enter this setup code"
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
    let router = Router::new()
        .route("/", get(page).post(submit))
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
        .fallback(get(|| async {
            (StatusCode::SERVICE_UNAVAILABLE, Html(redirect_page()))
        }))
        .with_state(Arc::clone(&wizard));
    let listener = TcpListener::bind(listen).await?;
    let finished = Arc::clone(&wizard);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move { finished.done.notified().await })
        .await
        .map_err(|err| AppError::message(err.to_string()))?;
    tracing::info!("setup complete; starting the logger");
    Ok(())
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

fn secure_headers(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        ),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

fn host_name(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|value| value.to_str().ok())
        .map(|host| {
            host.rsplit_once(':').map_or(host, |(name, port)| {
                if port.bytes().all(|b| b.is_ascii_digit()) {
                    name
                } else {
                    host
                }
            })
        })
        .filter(|host| valid_domain(host))
        .unwrap_or_default()
        .to_owned()
}

async fn page(State(wizard): State<Arc<Wizard>>, headers: HeaderMap) -> Response {
    let form = SetupForm {
        domain: host_name(&headers),
        region: "eu".to_owned(),
        username: "admin".to_owned(),
        ..SetupForm::default()
    };
    secure_headers(Html(render(&wizard.needs, &form, None)).into_response())
}

async fn submit(State(wizard): State<Arc<Wizard>>, Form(form): Form<SetupForm>) -> Response {
    let mut attempts = wizard.attempts.lock().await;
    if *attempts >= 20 {
        return secure_headers(
            (
                StatusCode::TOO_MANY_REQUESTS,
                Html(render(
                    &wizard.needs,
                    &form,
                    Some("Trop d'essais. Redémarrez le conteneur pour obtenir un nouveau code."),
                )),
            )
                .into_response(),
        );
    }
    let expected = normalized_code(&wizard.code);
    if !crypto::constant_time_eq(normalized_code(&form.code).as_bytes(), expected.as_bytes()) {
        *attempts += 1;
        tracing::warn!(attempts = *attempts, "setup: wrong setup code");
        // Slow guessing down without blocking the owner for long.
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        return error(
            &wizard,
            &form,
            "Code d'installation incorrect. Il est affiché dans les journaux du conteneur (docker compose logs tesla-logger).",
        );
    }
    match apply(&wizard, &form).await {
        Ok(()) => {
            wizard.done.notify_one();
            secure_headers(Html(done_page()).into_response())
        }
        Err(Invalid(message)) => error(&wizard, &form, message),
    }
}

fn error(wizard: &Wizard, form: &SetupForm, message: &str) -> Response {
    secure_headers(
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Html(render(&wizard.needs, form, Some(message))),
        )
            .into_response(),
    )
}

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
                "Nom de domaine invalide : indiquez seulement le nom, par exemple tesla.example.com.",
            ));
        }
        let Some(audience) = audience_for(form.region.trim()) else {
            return Err(Invalid("Choisissez la région du compte Tesla."));
        };
        let client_id = form.client_id.trim();
        let client_secret = form.client_secret.trim();
        if client_id.is_empty()
            || client_id.len() > 200
            || client_secret.is_empty()
            || client_secret.len() > 500
        {
            return Err(Invalid(
                "L'identifiant et le secret de l'application Tesla sont obligatoires.",
            ));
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
                "Nom d'utilisateur : 2 à 64 lettres, chiffres, points, tirets ou soulignés.",
            ));
        }
        if form.password.chars().count() < 12 {
            return Err(Invalid(
                "Le mot de passe doit faire au moins 12 caractères.",
            ));
        }
        if form.password != form.password_again {
            return Err(Invalid("Les deux mots de passe sont différents."));
        }
        Some((username.to_owned(), form.password.clone()))
    } else {
        None
    };
    if !values.is_empty() {
        store(&wizard.pool, &wizard.key, &values).await.map_err(|err| {
            tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "setup: saving failed");
            Invalid("Enregistrement impossible : voir les journaux du serveur.")
        })?;
    }
    if let Some((username, password)) = admin {
        crate::identity::create_first_admin(&wizard.pool, &username, &password)
            .await
            .map_err(|err| {
                tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "setup: account creation failed");
                Invalid("Création du compte impossible : voir les journaux du serveur.")
            })?;
    }
    Ok(())
}

fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

const STYLE: &str = "body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#1b1b1f;background:#fafafa}\
h1{font-size:1.6rem}fieldset{border:1px solid #c8c8d0;border-radius:.6rem;margin:1.2rem 0;padding:1rem}\
legend{font-weight:600;padding:0 .4rem}label{display:block;margin:.8rem 0 .2rem;font-weight:500}\
input,select{width:100%;box-sizing:border-box;padding:.6rem;font-size:1rem;border:1px solid #8a8a96;border-radius:.4rem;min-height:44px}\
button{margin-top:1.2rem;padding:.8rem 1.4rem;font-size:1rem;border:0;border-radius:.4rem;background:#1f5fbf;color:#fff;min-height:44px;cursor:pointer}\
.hint{color:#55555f;font-size:.9rem}.err{background:#fde8e8;border:1px solid #c0392b;color:#8a1f13;padding:.8rem;border-radius:.4rem}\
code{background:#ececf2;padding:.1rem .3rem;border-radius:.2rem;word-break:break-all}\
@media (prefers-color-scheme:dark){body{background:#16161a;color:#e8e8ee}input,select{background:#202027;color:#e8e8ee}code{background:#2a2a33}.hint{color:#a8a8b4}fieldset{border-color:#3a3a46}}";

fn render(needs: &Needs, form: &SetupForm, error: Option<&str>) -> String {
    let mut body = String::new();
    if let Some(message) = error {
        let _ = write!(
            body,
            "<p class=\"err\" role=\"alert\">{}</p>",
            escape(message)
        );
    }
    body.push_str(
        "<form method=\"post\" action=\"/\"><fieldset><legend>Code d'installation</legend>\
         <p class=\"hint\">Pour prouver que ce serveur est le vôtre : le code est dans les journaux, \
         ligne « setup required » (<code>docker compose logs tesla-logger</code>).</p>\
         <label for=\"code\">Code</label>\
         <input id=\"code\" name=\"code\" required autocomplete=\"off\" autocapitalize=\"characters\" spellcheck=\"false\"></fieldset>",
    );
    if needs.tesla {
        let domain = escape(needs.domain.as_deref().unwrap_or(form.domain.trim()));
        let domain_field = if needs.domain.is_some() {
            format!("<p>Domaine public : <strong>{domain}</strong></p>")
        } else {
            format!(
                "<label for=\"domain\">Nom de domaine public de ce serveur</label>\
                 <input id=\"domain\" name=\"domain\" required value=\"{domain}\" placeholder=\"tesla.example.com\" inputmode=\"url\" autocapitalize=\"none\" spellcheck=\"false\">"
            )
        };
        let shown = if domain.is_empty() {
            "votre-domaine".to_owned()
        } else {
            domain.clone()
        };
        let selected = |region: &str| {
            if form.region == region {
                " selected"
            } else {
                ""
            }
        };
        let _ = write!(
            body,
            "<fieldset><legend>Application Tesla</legend>\
             <p class=\"hint\">Créez une application sur <a href=\"https://developer.tesla.com\" rel=\"noreferrer\">developer.tesla.com</a> \
             (sans le mot « tesla » dans son nom) et déclarez l'URI de redirection \
             <code>https://{shown}/auth/callback</code>.</p>\
             {domain_field}\
             <label for=\"region\">Région du compte Tesla</label>\
             <select id=\"region\" name=\"region\"><option value=\"eu\"{eu}>Europe, Moyen-Orient, Afrique</option>\
             <option value=\"na\"{na}>Amérique du Nord, Asie-Pacifique</option><option value=\"cn\"{cn}>Chine</option></select>\
             <label for=\"client_id\">Client ID</label>\
             <input id=\"client_id\" name=\"client_id\" required value=\"{client_id}\" autocomplete=\"off\" spellcheck=\"false\">\
             <label for=\"client_secret\">Client secret</label>\
             <input id=\"client_secret\" name=\"client_secret\" type=\"password\" required autocomplete=\"off\">\
             <p class=\"hint\">Le secret est chiffré dans la base de données.</p></fieldset>",
            eu = selected("eu"),
            na = selected("na"),
            cn = selected("cn"),
            client_id = escape(form.client_id.trim()),
        );
    }
    if needs.admin {
        let _ = write!(
            body,
            "<fieldset><legend>Compte administrateur</legend>\
             <label for=\"username\">Nom d'utilisateur</label>\
             <input id=\"username\" name=\"username\" required value=\"{username}\" autocomplete=\"username\" autocapitalize=\"none\">\
             <label for=\"password\">Mot de passe (12 caractères minimum)</label>\
             <input id=\"password\" name=\"password\" type=\"password\" required minlength=\"12\" autocomplete=\"new-password\">\
             <label for=\"password_again\">Confirmation</label>\
             <input id=\"password_again\" name=\"password_again\" type=\"password\" required minlength=\"12\" autocomplete=\"new-password\">\
             <p class=\"hint\">À la première connexion, vous configurerez la double authentification.</p></fieldset>",
            username = escape(form.username.trim()),
        );
    }
    body.push_str("<button type=\"submit\">Terminer l'installation</button></form>");
    page_shell("Installation", &body)
}

fn page_shell(title: &str, body: &str) -> String {
    format!(
        "<!DOCTYPE html><html lang=\"fr\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>{title} · Tailsa</title><style>{STYLE}</style></head>\
         <body><main><h1>{title} de Tailsa</h1>{body}</main></body></html>"
    )
}

fn done_page() -> String {
    page_shell(
        "Installation terminée",
        "<p>Le serveur redémarre avec cette configuration. Dans quelques secondes, \
         <a href=\"/\">connectez-vous</a>, puis ouvrez <strong>Connexion Tesla</strong> pour enregistrer \
         l'application, vous connecter à votre compte Tesla et ajouter la clé virtuelle à la voiture.</p>",
    )
}

fn redirect_page() -> String {
    page_shell(
        "Installation",
        "<p>Ce serveur n'est pas encore configuré. <a href=\"/\">Ouvrir l'assistant d'installation</a>.</p>",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn the_form_escapes_what_it_echoes() {
        let form = SetupForm {
            domain: "\"><script>".to_owned(),
            client_id: "<b>".to_owned(),
            ..SetupForm::default()
        };
        let html = render(
            &Needs {
                tesla: true,
                admin: true,
                domain: None,
            },
            &form,
            Some("<i>"),
        );
        assert!(!html.contains("<script>"));
        assert!(!html.contains("<b>"));
        assert!(!html.contains("<i>"));
    }

    #[test]
    fn host_name_comes_from_the_request_without_its_port() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::HOST,
            HeaderValue::from_static("tesla.example.com:443"),
        );
        assert_eq!(host_name(&headers), "tesla.example.com");
        headers.insert(header::HOST, HeaderValue::from_static("192.168.1.10:4000"));
        assert_eq!(host_name(&headers), "192.168.1.10");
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
        assert!(value.is_empty());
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
}
