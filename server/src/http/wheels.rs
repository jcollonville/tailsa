// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Wheels the official Tesla render can show, per body.
//!
//! The compositor answers an unknown or unsupported wheel code with HTTP 200 and
//! a car without wheels, so only codes checked by eye against the render
//! (`model`, `$MTY46`/`$MT347` trim where one is used, `$PPSW`, view `STUD_3QTR`)
//! are listed. A code outside this list is never stored and never sent to Tesla.
//! Labels say what the render draws, not what the car declares.

use axum::extract::{Form, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Deserializer, Serialize};

use super::car::{Body, Look};
use super::dark_wheels::LOCAL_GEMINI19_BLACK;
use super::render::Spec;
use super::{ApiError, api_session, vehicle_visible};
use crate::app::AppState;

/// One wheel the compositor draws for a body.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct WheelChoice {
    pub code: &'static str,
    pub label: &'static str,
}

const fn wheel(code: &'static str, label: &'static str) -> WheelChoice {
    WheelChoice { code, label }
}

const MODEL_3: &[WheelChoice] = &[
    wheel("W38B", "Aero 18 pouces"),
    wheel("W40B", "18 pouces, noires"),
    wheel("W39B", "Sport 19 pouces, argent"),
    wheel("W39P", "Sport 19 pouces, étriers rouges"),
    wheel("W32P", "Performance 20 pouces, argent"),
    wheel("W32D", "Performance 20 pouces, grises, étriers rouges"),
    wheel("W33D", "Performance 20 pouces, noires, étriers rouges"),
];
const MODEL_Y: &[WheelChoice] = &[
    wheel("WY18B", "Aero 18 pouces"),
    wheel("WY19B", "Gemini 19 pouces, enjoliveurs gris"),
    wheel(LOCAL_GEMINI19_BLACK, "Gemini 19 pouces, noires"),
    wheel("WY19P", "Gemini 19 pouces, étriers rouges"),
    wheel("WY20P", "Induction 20 pouces, noires"),
    wheel("WY21P", "Überturbine 21 pouces, étriers rouges"),
];
const MODEL_S: &[WheelChoice] = &[
    wheel("WT19", "19 pouces, argent"),
    wheel("WTAS", "Slipstream 19 pouces, argent"),
    wheel("WTTB", "Cyclone 19 pouces, argent"),
    wheel("WT21", "Turbine 21 pouces, argent"),
    wheel("WTSG", "Turbine 21 pouces, grises"),
    wheel("WTAP", "Arachnid, noires et argent"),
];
const MODEL_X: &[WheelChoice] = &[
    wheel("WT20", "20 pouces, argent"),
    wheel("WTSC", "Sonic Carbon 20 pouces, grises"),
    wheel("WT22", "Turbine 22 pouces, argent"),
    wheel("WTUT", "Onyx 22 pouces, noires"),
];

/// The wheels offered for `body`, none for a body without a render.
pub(crate) fn choices(body: Body) -> &'static [WheelChoice] {
    match body {
        Body::Model3 => MODEL_3,
        Body::ModelY => MODEL_Y,
        Body::ModelS => MODEL_S,
        Body::ModelX => MODEL_X,
        Body::Cybertruck => &[],
    }
}

/// The wheels `body` offers that the render service can draw right now: the
/// local ones are left out when they cannot be drawn.
async fn offered(app: &AppState, spec: &Spec) -> Vec<&'static WheelChoice> {
    let mut offered = Vec::new();
    for wheel in choices(spec.body()) {
        if wheel.code != LOCAL_GEMINI19_BLACK
            || app.inner.car_renders.dark_gemini_available(spec).await
        {
            offered.push(wheel);
        }
    }
    offered
}

/// The listed code equal to `code`, if `body` offers it. Exact match only.
pub(crate) fn choice(body: Body, code: &str) -> Option<&'static str> {
    choices(body)
        .iter()
        .find(|wheel| wheel.code == code)
        .map(|wheel| wheel.code)
}

/// Text of the default option: the wheel the car declares, or just "Automatique".
pub(crate) fn auto_label(wheel_type: Option<&str>) -> String {
    let declared = wheel_type.and_then(|text| {
        let diameter = super::render::rim_diameter(text)?;
        let name: String = text.chars().take_while(char::is_ascii_alphabetic).collect();
        let name = match name.to_ascii_lowercase().as_str() {
            "" => return None,
            "apollo" => "Gemini".to_owned(),
            "pinwheel" => "Aero".to_owned(),
            "uberturbine" => "Überturbine".to_owned(),
            _ => name,
        };
        Some(format!("{name} {diameter} pouces"))
    });
    match declared {
        Some(wheel) => format!("Automatique (d'après la voiture : {wheel})"),
        None => "Automatique".to_owned(),
    }
}

pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/api/v1/vehicles/{id}/wheels", get(wheels).put(save_wheel))
}

#[derive(sqlx::FromRow)]
struct VehicleWheels {
    model: Option<String>,
    exterior_color: Option<String>,
    wheel_type: Option<String>,
    wheel_render: Option<String>,
}

impl VehicleWheels {
    /// The automatic render of a car whose model is known, which is also what
    /// tells the body the wheels are chosen for.
    fn automatic(&self) -> Option<Spec> {
        let look = Look::from(self.model.as_deref(), self.exterior_color.as_deref());
        look.model?;
        Spec::from_vehicle(
            look.body,
            self.exterior_color.as_deref(),
            self.wheel_type.as_deref(),
        )
    }
}

async fn load(app: &AppState, id: i64) -> Result<VehicleWheels, ApiError> {
    if !vehicle_visible(id) {
        return Err(ApiError::NotFound);
    }
    sqlx::query_as::<_, VehicleWheels>(
        "SELECT model, exterior_color, wheel_type, wheel_render FROM vehicles WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .map_err(|err| {
        tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "wheel lookup failed");
        ApiError::Internal
    })?
    .ok_or(ApiError::NotFound)
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct WheelOptionJson {
    /// Code to send to `PUT /api/v1/vehicles/{id}/wheels` and as `?wheel=` of `car.png`.
    pub code: &'static str,
    /// French label of what the render draws.
    pub label: &'static str,
}

/// The wheel preference of one vehicle.
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct WheelsJson {
    /// The wheel picked in Réglages, `null` for Automatique.
    pub selected: Option<String>,
    /// Text of the Automatique option, naming the wheel the car declares.
    pub auto_label: String,
    /// The code Automatique resolves to, `null` when the car has no render.
    pub auto_wheel: Option<&'static str>,
    /// Wheels the render can draw for this body; empty when there is no render.
    pub options: Vec<WheelOptionJson>,
    /// Whether this session may change the preference (an admin session).
    pub can_edit: bool,
}

async fn view(app: &AppState, row: &VehicleWheels) -> WheelsJson {
    let automatic = row.automatic();
    let options = match &automatic {
        Some(spec) => offered(app, spec).await,
        None => Vec::new(),
    };
    WheelsJson {
        selected: row
            .wheel_render
            .as_deref()
            .and_then(|code| options.iter().find(|wheel| wheel.code == code))
            .map(|wheel| wheel.code.to_owned()),
        auto_label: auto_label(row.wheel_type.as_deref()),
        auto_wheel: automatic.as_ref().map(Spec::wheel_code),
        options: options
            .iter()
            .map(|wheel| WheelOptionJson {
                code: wheel.code,
                label: wheel.label,
            })
            .collect(),
        can_edit: api_session().is_some_and(|grant| grant.admin),
    }
}

#[utoipa::path(get, path = "/api/v1/vehicles/{id}/wheels", tag = "read",
    params(("id" = i64, Path, description = "Record id")),
    responses((status = 200, body = WheelsJson), (status = 401, body = super::ErrorBody),
        (status = 404, body = super::ErrorBody)))]
pub(crate) async fn wheels(
    State(app): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<WheelsJson>, ApiError> {
    Ok(Json(view(&app, &load(&app, id).await?).await))
}

/// `wheel` is required: a code to pick it, `null` for Automatique.
#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct WheelChoiceJson {
    #[serde(deserialize_with = "present")]
    #[schema(value_type = Option<String>)]
    pub wheel: Option<String>,
}

fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    Option::deserialize(deserializer)
}

/// Validates `wanted` against the vehicle's body, stores it and audits the change.
/// `None` goes back to Automatique. Returns the vehicle as it is now.
async fn store_choice(
    app: &AppState,
    actor: i64,
    id: i64,
    wanted: Option<&str>,
) -> Result<VehicleWheels, ApiError> {
    let mut row = load(app, id).await?;
    let code = match wanted {
        None => None,
        Some(code) => {
            let spec = row
                .automatic()
                .ok_or(ApiError::BadRequest(super::render::UNKNOWN_WHEEL))?;
            let wheel = offered(app, &spec)
                .await
                .into_iter()
                .find(|wheel| wheel.code == code)
                .ok_or(ApiError::BadRequest(super::render::UNKNOWN_WHEEL))?;
            Some(wheel.code)
        }
    };
    sqlx::query("UPDATE vehicles SET wheel_render = $2 WHERE id = $1")
        .bind(id)
        .bind(code)
        .execute(&app.inner.db)
        .await
        .map_err(|err| {
            tracing::error!(error = %crate::error::redact_secrets(&err.to_string()), "wheel save failed");
            ApiError::Internal
        })?;
    crate::identity::audit(
        &app.inner.db,
        Some(actor),
        "vehicle.wheel",
        "ok",
        &serde_json::json!({ "vehicle_id": id, "wheel": code }).to_string(),
    )
    .await;
    row.wheel_render = code.map(str::to_owned);
    Ok(row)
}

#[utoipa::path(put, path = "/api/v1/vehicles/{id}/wheels", tag = "write",
    params(("id" = i64, Path, description = "Record id")), request_body = WheelChoiceJson,
    responses((status = 200, body = WheelsJson), (status = 400, body = super::ErrorBody),
        (status = 403, body = super::ErrorBody), (status = 404, body = super::ErrorBody)))]
pub(crate) async fn save_wheel(
    State(app): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<WheelChoiceJson>,
) -> Result<Json<WheelsJson>, ApiError> {
    let grant = api_session()
        .filter(|grant| grant.admin)
        .ok_or(ApiError::Forbidden)?;
    let row = store_choice(&app, grant.user_id, id, body.wheel.as_deref()).await?;
    Ok(Json(view(&app, &row).await))
}

#[derive(Deserialize)]
pub(super) struct WheelForm {
    csrf: String,
    #[serde(default)]
    wheel: String,
}

/// `POST /v/{id}/wheels`: the console form, same rules as the JSON `PUT`: an
/// admin session, the CSRF field, a vehicle the session can see.
pub(super) async fn console_save(
    State(app): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Form(form): Form<WheelForm>,
) -> Response {
    let Some(page) = super::ui::signed_page(&app, &headers).await else {
        return Redirect::to("/").into_response();
    };
    if !super::ui::csrf_ok(&headers, &form.csrf) || !page.admin {
        return (StatusCode::FORBIDDEN, "admin required").into_response();
    }
    if !page.vehicles.iter().any(|vehicle| vehicle.id == id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let wanted = (!form.wheel.is_empty()).then_some(form.wheel.as_str());
    let Some(actor) = super::ui_session(&app, &headers).await else {
        return Redirect::to("/").into_response();
    };
    match store_choice(&app, actor.user_id, id, wanted).await {
        Ok(_) => Redirect::to("/settings?wheels=saved").into_response(),
        Err(ApiError::BadRequest(message)) => (StatusCode::BAD_REQUEST, message).into_response(),
        Err(ApiError::NotFound) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// Alternative text of the large preview, naming the car and the ticked wheels.
pub(super) fn preview_alt(name: &str, label: &str) -> String {
    format!("Aperçu : {name}, {label}")
}

/// The « Véhicule » block of Réglages: one radio group per car that has an
/// official render. Without script the form posts and the page reloads.
pub(super) async fn console_section(
    app: &AppState,
    csrf: &str,
    admin: bool,
    cars: &[(i64, String)],
    saved: bool,
) -> String {
    let mut blocks = Vec::new();
    for (id, name) in cars {
        let Ok(row) = load(app, *id).await else {
            continue;
        };
        let wheels = view(app, &row).await;
        if !wheels.options.is_empty() {
            blocks.push((*id, name, wheels));
        }
    }
    maud::html! {
        section class="card" aria-labelledby="vehicle-heading" {
            h2 id="vehicle-heading" { "Véhicule" }
            @if blocks.is_empty() {
                p class="muted" { "Aucun véhicule n'a d'image officielle dont on puisse choisir les jantes." }
            }
            @for (id, name, wheels) in &blocks {
                @let chosen = wheels.selected.as_deref().or(wheels.auto_wheel).unwrap_or_default();
                @let chosen_label = wheels
                    .selected
                    .as_deref()
                    .and_then(|code| {
                        wheels
                            .options
                            .iter()
                            .find(|option| option.code == code)
                            .map(|option| option.label)
                    })
                    .unwrap_or(wheels.auto_label.as_str());
                @let url = |code: &str| format!("/v/{id}/car.png?wheel={code}");
                form class="wheels stack" method="post" action={"/v/" (id) "/wheels"} data-wheels=(id) {
                    input type="hidden" name="csrf" value=(csrf);
                    h3 { (name) }
                    div class="wheels-layout" {
                        fieldset class="wheel-picker" disabled[!admin] {
                            legend { "Jantes affichées" }
                            label class="wheel-option" {
                                input type="radio" name="wheel" value="" checked[wheels.selected.is_none()]
                                    data-preview=(url(wheels.auto_wheel.unwrap_or_default()))
                                    data-alt=(preview_alt(name, &wheels.auto_label));
                                img src=(url(wheels.auto_wheel.unwrap_or_default())) alt="" width="96" height="54" loading="lazy";
                                span { (wheels.auto_label) }
                            }
                            @for option in &wheels.options {
                                label class="wheel-option" {
                                    input type="radio" name="wheel" value=(option.code)
                                        checked[wheels.selected.as_deref() == Some(option.code)]
                                        data-preview=(url(option.code))
                                        data-alt=(preview_alt(name, option.label));
                                    img src=(url(option.code)) alt="" width="96" height="54" loading="lazy";
                                    span { (option.label) }
                                }
                            }
                        }
                        img class="wheel-preview" src=(url(chosen)) alt=(preview_alt(name, chosen_label)) width="400" height="225";
                    }
                    @if admin {
                        button type="submit" { "Enregistrer" }
                    } @else {
                        p class="muted" { "Seul un administrateur peut changer les jantes." }
                    }
                }
            }
            p class="wheel-status" role="status" aria-live="polite" {
                @if saved { "Jantes enregistrées" }
            }
            script src="/static/wheels.js" defer {}
        }
    }
    .into_string()
}

#[cfg(test)]
mod tests {
    use super::{auto_label, choice, choices, preview_alt};
    use crate::http::car::Body;

    const BODIES: [Body; 4] = [Body::Model3, Body::ModelY, Body::ModelS, Body::ModelX];

    #[test]
    fn preview_alt_names_the_car_and_the_chosen_wheels() {
        assert_eq!(
            preview_alt(
                "Roues",
                "Automatique (d'après la voiture : Gemini 19 pouces)",
            ),
            "Aperçu : Roues, Automatique (d'après la voiture : Gemini 19 pouces)"
        );
        assert_eq!(
            preview_alt("Roues", "Induction 20 pouces, noires"),
            "Aperçu : Roues, Induction 20 pouces, noires"
        );
    }

    #[test]
    fn every_body_with_a_render_offers_wheels_and_cybertruck_none() {
        for body in BODIES {
            assert!(choices(body).len() >= 3, "{body:?}");
        }
        assert_eq!(choices(Body::Cybertruck), []);
    }

    #[test]
    fn codes_are_unique_well_formed_and_labelled() {
        for body in BODIES {
            let mut seen = std::collections::HashSet::new();
            for wheel in choices(body) {
                assert!(seen.insert(wheel.code), "{} twice", wheel.code);
                let tesla_code = wheel.code.len() <= 5
                    && wheel
                        .code
                        .chars()
                        .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
                let local_code = wheel.code.starts_with("local-")
                    && wheel
                        .code
                        .chars()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
                assert!(tesla_code || local_code, "{}", wheel.code);
                assert!(wheel.label.chars().count() >= 8, "{}", wheel.code);
            }
        }
    }

    #[test]
    fn the_dark_gemini_is_a_model_y_option_only() {
        assert_eq!(
            choice(Body::ModelY, "local-gemini19-black"),
            Some("local-gemini19-black")
        );
        for body in [Body::Model3, Body::ModelS, Body::ModelX, Body::Cybertruck] {
            assert_eq!(choice(body, "local-gemini19-black"), None, "{body:?}");
        }
        let dark = choices(Body::ModelY)
            .iter()
            .find(|wheel| wheel.code == "local-gemini19-black")
            .unwrap();
        assert_eq!(dark.label, "Gemini 19 pouces, noires");
    }

    #[test]
    fn choice_accepts_only_codes_of_that_body() {
        assert_eq!(choice(Body::ModelY, "WY20P"), Some("WY20P"));
        assert_eq!(choice(Body::ModelY, "W38B"), None);
        assert_eq!(choice(Body::Model3, "W38B"), Some("W38B"));
        assert_eq!(choice(Body::ModelX, "WY20P"), None);
        assert_eq!(choice(Body::Cybertruck, "WY20P"), None);
        for bad in [
            "",
            " WY20P",
            "wy20p",
            "WY20P,WY19B",
            "$WY20P",
            "WY20P\n",
            "WY0S",
        ] {
            assert_eq!(choice(Body::ModelY, bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_automatic_wheels_are_always_offered() {
        for (body, wheel) in [
            (Body::Model3, "Pinwheel18"),
            (Body::ModelY, "Gemini19"),
            (Body::ModelS, "Turbine19"),
            (Body::ModelX, "Turbine22"),
        ] {
            let auto =
                crate::http::render::Spec::from_vehicle(body, Some("PearlWhite"), Some(wheel))
                    .unwrap();
            assert!(choice(body, auto.wheel_code()).is_some(), "{body:?}");
        }
    }

    #[test]
    fn automatic_label_names_the_wheel_the_car_declares() {
        assert_eq!(
            auto_label(Some("Apollo19MetallicShadow")),
            "Automatique (d'après la voiture : Gemini 19 pouces)"
        );
        assert_eq!(
            auto_label(Some("Pinwheel18")),
            "Automatique (d'après la voiture : Aero 18 pouces)"
        );
        assert_eq!(
            auto_label(Some("Induction20")),
            "Automatique (d'après la voiture : Induction 20 pouces)"
        );
        for unknown in [None, Some(""), Some("19"), Some("Gemini"), Some("Wheel99")] {
            assert_eq!(auto_label(unknown), "Automatique", "{unknown:?}");
        }
    }

    const MIGRATION: &str = include_str!("../../migrations/0021_vehicle_wheel_render_local.sql");

    #[test]
    fn the_migration_check_lists_exactly_the_offered_codes() {
        let mut offered: Vec<&str> = BODIES
            .into_iter()
            .flat_map(|body| choices(body).iter().map(|wheel| wheel.code))
            .collect();
        offered.sort_unstable();
        let mut checked: Vec<&str> = MIGRATION
            .lines()
            .filter(|line| !line.trim_start().starts_with("--"))
            .flat_map(|line| line.split('\'').skip(1).step_by(2))
            .collect();
        checked.sort_unstable();
        assert_eq!(checked, offered);
    }

    #[tokio::test]
    async fn the_column_is_nullable_and_only_takes_offered_codes() {
        let Some(db) = crate::test_util::TestDb::migrated("wheel-render-column").await else {
            return;
        };
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO vehicles (vin, name, model) VALUES ('5YJYTESTVIN000050', 'Roues', 'modely')
             RETURNING id",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let stored = |id: i64| {
            let pool = db.pool.clone();
            async move {
                sqlx::query_scalar::<_, Option<String>>(
                    "SELECT wheel_render FROM vehicles WHERE id = $1",
                )
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        assert_eq!(stored(id).await, None);
        for body in BODIES {
            for wheel in choices(body) {
                sqlx::query("UPDATE vehicles SET wheel_render = $2 WHERE id = $1")
                    .bind(id)
                    .bind(wheel.code)
                    .execute(&db.pool)
                    .await
                    .unwrap();
                assert_eq!(stored(id).await.as_deref(), Some(wheel.code));
            }
        }
        sqlx::query("UPDATE vehicles SET wheel_render = NULL WHERE id = $1")
            .bind(id)
            .execute(&db.pool)
            .await
            .unwrap();
        for bad in [
            "",
            "WY0S",
            "wy20p",
            "WY20P ",
            "Gemini19",
            "LOCAL-GEMINI19-BLACK",
            "local-gemini19-black ",
        ] {
            let refused = sqlx::query("UPDATE vehicles SET wheel_render = $2 WHERE id = $1")
                .bind(id)
                .bind(bad)
                .execute(&db.pool)
                .await;
            assert!(refused.is_err(), "{bad:?} was stored");
        }
        assert_eq!(stored(id).await, None);
    }
}
