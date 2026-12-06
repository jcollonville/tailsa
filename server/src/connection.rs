// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Ordered setup checklist for the Tesla connection screen.
//!
//! Each step is computed here. The page prints the label in words; colour is extra.
//! Tesla documents no server endpoint that revokes a Fleet token. The consent page
//! is a link the user opens, not a call this server makes.

use std::time::Duration;

use chrono::{DateTime, Utc};
use tesla_auth::Scope;

use crate::qr;

const EXPIRING: chrono::Duration = chrono::Duration::minutes(60);
const REQUIRED_STEPS: u8 = 5;

/// Cached partner and virtual-key answers. Tesla is not called on every render.
pub(crate) struct LinkCache {
    pub partner: PartnerState,
    pub partner_at: Option<std::time::Instant>,
    pub pairing: std::collections::BTreeMap<String, KeyState>,
    pub pairing_at: Option<std::time::Instant>,
}

impl LinkCache {
    pub(crate) fn unknown() -> Self {
        Self {
            partner: PartnerState::Unknown {
                reason: PartnerUnknown::Unchecked,
            },
            partner_at: None,
            pairing: std::collections::BTreeMap::new(),
            pairing_at: None,
        }
    }

    pub(crate) fn partner_fresh(&self, ttl: Duration) -> bool {
        self.partner_at.is_some_and(|at| at.elapsed() < ttl)
    }

    pub(crate) fn pairing_fresh(&self, ttl: Duration) -> bool {
        self.pairing_at.is_some_and(|at| at.elapsed() < ttl)
    }
}

/// Result of `GET /api/1/partner_accounts/public_key`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PartnerState {
    Registered,
    DifferentKey,
    Missing,
    Unknown { reason: PartnerUnknown },
}

/// Why the partner registration is not known.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PartnerUnknown {
    /// Not checked yet.
    Unchecked,
    /// The lookup failed.
    Failed,
    /// The lookup timed out.
    TimedOut,
}

/// Whether this application's virtual key is on the car.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeyState {
    Paired,
    Unpaired,
    Unknown,
}

/// Facts the page is allowed to show. No tokens and no private key.
pub(crate) struct Input {
    pub now: DateTime<Utc>,
    pub fleet_present: bool,
    pub fleet_readable: bool,
    pub fleet_expires: Option<DateTime<Utc>>,
    pub scopes: Vec<String>,
    pub refresh_failed: bool,
    pub partner: PartnerState,
    pub public_key_published: bool,
    pub domain: String,
    pub redirect_uri: String,
    pub client_configured: bool,
    pub client_id: String,
    pub region: tesla_auth::Region,
    pub fingerprint: String,
    pub telemetry_enabled: bool,
    pub telemetry_port: u16,
    pub fresh_for: Duration,
    pub is_admin: bool,
    pub vehicles: Vec<VehicleInput>,
}

pub(crate) struct VehicleInput {
    pub id: i64,
    pub name: String,
    pub key: KeyState,
    pub skip_reason: Option<String>,
    pub config_pushed: bool,
    pub last_message_age: Option<Duration>,
    /// Telemetry health code ([`crate::telemetry_health::TelemetryHealth::code`]),
    /// absent without telemetry.
    pub health: Option<&'static str>,
    pub health_tone: &'static str,
}

/// One row of the setup list. Codes only: the web app words them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GuideStep {
    pub index: u8,
    /// `domain`, `app`, `partner`, `account`, `key` or `telemetry`.
    pub id: &'static str,
    pub optional: bool,
    /// `done`, `todo`, `error` or `blocked`.
    pub state: &'static str,
    /// What the state rests on, per step (see [`build`]).
    pub detail: &'static str,
    /// Step to finish first, when `blocked`.
    pub needs: Option<u8>,
    /// Public key fingerprint (`domain`, `done`).
    pub fingerprint: Option<String>,
    /// Scopes the token lacks (`account`, `missing_scopes`).
    pub missing_scopes: Vec<String>,
    /// The token expires within the hour (`account`, `done`).
    pub expiring: bool,
    /// The last token refresh failed (`account`).
    pub refresh_failed: bool,
    pub action: Option<GuideAction>,
    pub manual: Option<Manual>,
    pub show_refresh: bool,
    pub cars: Vec<CarLine>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GuideAction {
    RegisterPartner,
    Connect,
    Pair { url: String, qr: String },
    ResendTelemetry,
}

/// Values to copy for a step done by hand. The text comes from the step.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Manual {
    pub copies: Vec<CopyValue>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CopyValue {
    /// `domain`, `public_key`, `redirect_uri`, `link`, `port` or `variable`.
    pub label: &'static str,
    pub value: String,
}

/// One vehicle in the `key` or `telemetry` step.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CarLine {
    pub name: String,
    /// `paired`, `unpaired` or `unknown` (`key` step).
    pub key: Option<&'static str>,
    /// `skipped`, `sent`, `not_sent` or `not_requested` (`telemetry` step).
    pub config: Option<&'static str>,
    /// Tesla's skip reason code when `config` is `skipped`.
    pub skip_reason: Option<String>,
    /// Seconds since the last telemetry message (`telemetry` step).
    pub message_age_s: Option<u64>,
    /// The last message is too old to replace polling.
    pub message_stale: bool,
    /// Telemetry health code, absent without telemetry.
    pub health: Option<&'static str>,
    pub health_tone: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct VehicleDeletion {
    pub id: i64,
    pub name: String,
}

/// What the connection page shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Report {
    pub steps: Vec<GuideStep>,
    /// Required steps done, out of [`REQUIRED_STEPS`].
    pub validated: u8,
    pub required: u8,
    pub show_disconnect: bool,
    pub revoke_url: Option<String>,
    pub deletions: Vec<VehicleDeletion>,
}

/// The setup guide. Details per step:
/// - `domain`: `ready`, `missing`, `key_unreadable`, `domain_unusable`;
/// - `app`: `configured`, `not_configured`;
/// - `partner`: `registered`, `different_key`, `not_registered`, `unchecked`,
///   `check_failed`, `check_timeout`;
/// - `account`: `usable`, `unreadable`, `no_token`, `expired`, `missing_scopes`;
/// - `key`: `paired`, `no_vehicle`, `add_key`, `unreadable`;
/// - `telemetry`: `receiving`, `disabled`, `no_vehicle`, `skipped`, `no_message`, `not_sent`;
/// - any `blocked` step: `needs_step`, with `needs`.
pub(crate) fn build(input: &Input) -> Report {
    let domain = display_domain(&input.domain);
    let redirect = redirect_uri(input, &domain);
    let public_key_url = public_key_url(&domain);
    let step0 = domain_step(input, &domain, &public_key_url);
    let step1 = app_step(input, &domain, &redirect, step0.validated());
    let step2 = partner_step(input, &domain, &step0, &step1);
    let step3 = account_step(input, &step2);
    let step4 = key_step(input, &domain, &step3);
    let step5 = telemetry_step(input, &step4);
    let validated = [&step0, &step1, &step2, &step3, &step4]
        .iter()
        .filter(|step| step.validated())
        .count();
    Report {
        show_disconnect: input.is_admin && step3.validated(),
        revoke_url: revoke_url(input),
        deletions: input
            .vehicles
            .iter()
            .map(|vehicle| VehicleDeletion {
                id: vehicle.id,
                name: vehicle.name.clone(),
            })
            .collect(),
        validated: u8::try_from(validated).unwrap_or(REQUIRED_STEPS),
        required: REQUIRED_STEPS,
        steps: vec![step0, step1, step2, step3, step4, step5],
    }
}

impl GuideStep {
    fn validated(&self) -> bool {
        self.state == "done"
    }

    fn new(index: u8, id: &'static str, state: &'static str, detail: &'static str) -> Self {
        Self {
            index,
            id,
            optional: false,
            state,
            detail,
            needs: None,
            fingerprint: None,
            missing_scopes: Vec::new(),
            expiring: false,
            refresh_failed: false,
            action: None,
            manual: None,
            show_refresh: false,
            cars: Vec::new(),
        }
    }

    fn with(mut self, action: Option<GuideAction>, copies: Vec<CopyValue>) -> Self {
        self.action = action;
        self.manual = Some(Manual { copies });
        self
    }
}

pub(crate) fn pairing_url(domain: &str) -> Option<String> {
    let domain = domain.trim().to_ascii_lowercase();
    if domain.is_empty()
        || domain.contains('/')
        || domain.contains(':')
        || domain.contains(' ')
        || domain.contains('@')
        || !domain.contains('.')
    {
        return None;
    }
    Some(format!("https://tesla.com/_ak/{domain}"))
}

/// A disconnected Fleet account must not call Tesla. Polling resumes once the
/// status is no longer `disconnected`.
pub(crate) fn disconnected_poll_wait(status: &str) -> Option<Duration> {
    (status == "disconnected").then(|| Duration::from_secs(60))
}

fn display_domain(domain: &str) -> String {
    domain.trim().to_ascii_lowercase()
}

fn domain_ready(domain: &str) -> bool {
    pairing_url(domain).is_some()
}

fn redirect_uri(input: &Input, domain: &str) -> String {
    let configured = input.redirect_uri.trim();
    if !configured.is_empty() {
        return configured.to_owned();
    }
    if domain_ready(domain) {
        format!("https://{domain}/auth/callback")
    } else {
        String::new()
    }
}

fn public_key_url(domain: &str) -> String {
    if domain_ready(domain) {
        format!("https://{domain}/.well-known/appspecific/com.tesla.3p.public-key.pem")
    } else {
        String::new()
    }
}

fn revoke_url(input: &Input) -> Option<String> {
    let client_id = input.client_id.trim();
    if client_id.is_empty() || !domain_ready(&input.domain) {
        return None;
    }
    let domain = display_domain(&input.domain);
    let back = format!("https://{domain}/connection");
    input
        .region
        .revoke_consent_url(client_id, &back)
        .ok()
        .map(|url| url.to_string())
}

fn blocked(index: u8, id: &'static str, needs: u8) -> GuideStep {
    let mut step = GuideStep::new(index, id, "blocked", "needs_step");
    step.needs = Some(needs);
    step
}

fn copy(label: &'static str, value: &str) -> CopyValue {
    CopyValue {
        label,
        value: value.to_owned(),
    }
}

fn domain_step(input: &Input, domain: &str, public_key_url: &str) -> GuideStep {
    let ready = domain_ready(domain);
    if ready && input.public_key_published {
        let mut step = GuideStep::new(0, "domain", "done", "ready");
        step.fingerprint = (!input.fingerprint.is_empty()).then(|| input.fingerprint.clone());
        return step;
    }
    let (state, detail) = match (ready, input.public_key_published) {
        (false, false) => ("todo", "missing"),
        (true, false) => ("error", "key_unreadable"),
        (false, true) => ("error", "domain_unusable"),
        (true, true) => unreachable!("both parts are validated above"),
    };
    let mut copies = Vec::new();
    if ready {
        copies.push(copy("domain", domain));
    }
    if !public_key_url.is_empty() {
        copies.push(copy("public_key", public_key_url));
    }
    GuideStep::new(0, "domain", state, detail).with(None, copies)
}

fn app_step(input: &Input, domain: &str, redirect: &str, domain_ok: bool) -> GuideStep {
    if !domain_ok {
        return blocked(1, "app", 0);
    }
    if input.client_configured {
        return GuideStep::new(1, "app", "done", "configured");
    }
    let mut copies = Vec::new();
    if domain_ready(domain) {
        copies.push(copy("domain", domain));
    }
    if !redirect.is_empty() {
        copies.push(copy("redirect_uri", redirect));
    }
    GuideStep::new(1, "app", "todo", "not_configured").with(None, copies)
}

fn partner_step(
    input: &Input,
    domain: &str,
    domain_step: &GuideStep,
    app: &GuideStep,
) -> GuideStep {
    if !domain_step.validated() {
        return blocked(2, "partner", 0);
    }
    if !app.validated() {
        return blocked(2, "partner", 1);
    }
    let (state, detail) = match &input.partner {
        PartnerState::Registered => return GuideStep::new(2, "partner", "done", "registered"),
        PartnerState::DifferentKey => ("error", "different_key"),
        PartnerState::Missing => ("todo", "not_registered"),
        PartnerState::Unknown { reason } => match reason {
            PartnerUnknown::Unchecked => ("todo", "unchecked"),
            PartnerUnknown::Failed => ("error", "check_failed"),
            PartnerUnknown::TimedOut => ("error", "check_timeout"),
        },
    };
    let action = input.is_admin.then_some(GuideAction::RegisterPartner);
    GuideStep::new(2, "partner", state, detail).with(action, vec![copy("domain", domain)])
}

fn account_step(input: &Input, partner: &GuideStep) -> GuideStep {
    if !partner.validated() {
        return blocked(3, "account", 2);
    }
    let connect = || input.is_admin.then_some(GuideAction::Connect);
    if !input.fleet_readable {
        return GuideStep::new(3, "account", "error", "unreadable").with(connect(), Vec::new());
    }
    if !input.fleet_present {
        return GuideStep::new(3, "account", "todo", "no_token").with(connect(), Vec::new());
    }
    let missing = missing_scopes(&input.scopes);
    let expired = input
        .fleet_expires
        .is_some_and(|expires| expires <= input.now);
    let expiring = input
        .fleet_expires
        .is_some_and(|expires| expires <= input.now + EXPIRING);
    if expired || !missing.is_empty() {
        let detail = if expired { "expired" } else { "missing_scopes" };
        let mut step = GuideStep::new(3, "account", "error", detail).with(connect(), Vec::new());
        if !expired {
            step.missing_scopes = missing;
        }
        step.refresh_failed = input.refresh_failed;
        step.show_refresh = input.is_admin && (expired || input.refresh_failed);
        return step;
    }
    let mut step = GuideStep::new(3, "account", "done", "usable");
    step.expiring = expiring;
    step.refresh_failed = input.refresh_failed;
    step.show_refresh = input.is_admin && (expiring || input.refresh_failed);
    step
}

fn missing_scopes(have: &[String]) -> Vec<String> {
    Scope::third_party_vehicle()
        .iter()
        .map(Scope::as_str)
        .filter(|scope| !have.iter().any(|item| item == scope))
        .map(str::to_owned)
        .collect()
}

fn car_line(vehicle: &VehicleInput) -> CarLine {
    CarLine {
        name: vehicle.name.clone(),
        key: None,
        config: None,
        skip_reason: None,
        message_age_s: None,
        message_stale: false,
        health: None,
        health_tone: "",
    }
}

fn key_step(input: &Input, domain: &str, account: &GuideStep) -> GuideStep {
    if !account.validated() {
        return blocked(4, "key", 3);
    }
    let cars = input
        .vehicles
        .iter()
        .map(|vehicle| CarLine {
            key: Some(key_code(vehicle.key)),
            ..car_line(vehicle)
        })
        .collect::<Vec<_>>();
    let url = pairing_url(domain).unwrap_or_default();
    let all_paired = !input.vehicles.is_empty()
        && input
            .vehicles
            .iter()
            .all(|vehicle| vehicle.key == KeyState::Paired);
    if all_paired {
        let mut step = GuideStep::new(4, "key", "done", "paired");
        step.cars = cars;
        return step;
    }
    let unknown = input
        .vehicles
        .iter()
        .any(|vehicle| vehicle.key == KeyState::Unknown);
    let unpaired = input
        .vehicles
        .iter()
        .any(|vehicle| vehicle.key == KeyState::Unpaired);
    let (state, detail) = if input.vehicles.is_empty() {
        ("todo", "no_vehicle")
    } else if unpaired || !unknown {
        ("todo", "add_key")
    } else {
        ("error", "unreadable")
    };
    let action = if url.is_empty() {
        None
    } else {
        let qr = qr::svg_labeled(&url, "QR").unwrap_or_default();
        Some(GuideAction::Pair {
            url: url.clone(),
            qr,
        })
    };
    let copies = if url.is_empty() {
        Vec::new()
    } else {
        vec![copy("link", &url)]
    };
    let mut step = GuideStep::new(4, "key", state, detail).with(action, copies);
    step.cars = cars;
    step
}

fn telemetry_step(input: &Input, key: &GuideStep) -> GuideStep {
    if !key.validated() {
        let mut step = blocked(5, "telemetry", 4);
        step.optional = true;
        return step;
    }
    let cars = input
        .vehicles
        .iter()
        .map(|vehicle| CarLine {
            config: Some(config_code(vehicle, input.telemetry_enabled)),
            skip_reason: vehicle.skip_reason.clone(),
            message_age_s: vehicle.last_message_age.map(|age| age.as_secs()),
            message_stale: vehicle
                .last_message_age
                .is_some_and(|age| age > input.fresh_for),
            health: vehicle.health,
            health_tone: vehicle.health_tone,
            ..car_line(vehicle)
        })
        .collect::<Vec<_>>();
    let received = |vehicle: &VehicleInput| vehicle.last_message_age.is_some();
    let ready = input.telemetry_enabled
        && !input.vehicles.is_empty()
        && input.vehicles.iter().all(|vehicle| {
            vehicle.skip_reason.is_none() && vehicle.config_pushed && received(vehicle)
        });
    if ready {
        let mut step = GuideStep::new(5, "telemetry", "done", "receiving");
        step.optional = true;
        step.cars = cars;
        return step;
    }
    let skipped = input
        .vehicles
        .iter()
        .any(|vehicle| vehicle.skip_reason.is_some());
    let (state, detail) = if !input.telemetry_enabled {
        ("todo", "disabled")
    } else if input.vehicles.is_empty() {
        ("todo", "no_vehicle")
    } else if skipped {
        ("error", "skipped")
    } else if input.vehicles.iter().all(|vehicle| vehicle.config_pushed) {
        ("todo", "no_message")
    } else {
        ("todo", "not_sent")
    };
    let action =
        (input.is_admin && input.telemetry_enabled).then_some(GuideAction::ResendTelemetry);
    let copies = if input.telemetry_enabled {
        Vec::new()
    } else {
        vec![
            copy("port", &input.telemetry_port.to_string()),
            copy("variable", "TELEMETRY_ENABLED=true"),
        ]
    };
    let mut step = GuideStep::new(5, "telemetry", state, detail).with(action, copies);
    step.optional = true;
    step.cars = cars;
    step
}

fn key_code(state: KeyState) -> &'static str {
    match state {
        KeyState::Paired => "paired",
        KeyState::Unpaired => "unpaired",
        KeyState::Unknown => "unknown",
    }
}

fn config_code(vehicle: &VehicleInput, telemetry_enabled: bool) -> &'static str {
    if vehicle.skip_reason.is_some() {
        "skipped"
    } else if vehicle.config_pushed {
        "sent"
    } else if telemetry_enabled {
        "not_sent"
    } else {
        "not_requested"
    }
}

#[cfg(test)]
fn sample_input() -> Input {
    Input {
        now: Utc::now(),
        fleet_present: false,
        fleet_readable: true,
        fleet_expires: None,
        scopes: Vec::new(),
        refresh_failed: false,
        partner: PartnerState::Missing,
        public_key_published: true,
        domain: "logger.example".to_owned(),
        redirect_uri: "https://logger.example/auth/callback".to_owned(),
        client_configured: true,
        client_id: "logger-app".to_owned(),
        region: tesla_auth::Region::Europe,
        fingerprint: "sha256:abcd".to_owned(),
        telemetry_enabled: false,
        telemetry_port: 4443,
        fresh_for: Duration::from_secs(900),
        is_admin: true,
        vehicles: Vec::new(),
    }
}

#[cfg(test)]
fn full_scopes() -> Vec<String> {
    Scope::third_party_vehicle()
        .iter()
        .map(|scope| scope.as_str().to_owned())
        .collect()
}

#[cfg(test)]
fn guide(report: &Report, index: u8) -> &GuideStep {
    report
        .steps
        .iter()
        .find(|step| step.index == index)
        .unwrap_or_else(|| panic!("step {index}"))
}

#[cfg(test)]
mod tests {
    use super::{
        GuideAction, Input, KeyState, PartnerState, VehicleInput, build, disconnected_poll_wait,
        guide, pairing_url,
    };
    use chrono::{Duration as ChronoDuration, Utc};
    use std::time::Duration;

    fn ready() -> Input {
        let mut input = super::sample_input();
        input.partner = PartnerState::Registered;
        input.fleet_present = true;
        input.fleet_expires = Some(Utc::now() + ChronoDuration::hours(8));
        input.scopes = super::full_scopes();
        input.vehicles = vec![VehicleInput {
            id: 4,
            name: "Faucon".to_owned(),
            key: KeyState::Paired,
            skip_reason: None,
            config_pushed: false,
            last_message_age: None,
            health: None,
            health_tone: "",
        }];
        input
    }

    #[test]
    fn step_five_carries_the_telemetry_health_chip() {
        let mut facts = ready();
        facts.telemetry_enabled = true;
        facts.vehicles[0].config_pushed = true;
        facts.vehicles[0].last_message_age = Some(Duration::from_secs(30));
        facts.vehicles[0].health = Some("silent_while_online");
        facts.vehicles[0].health_tone = "warn";
        let report = build(&facts);
        assert_eq!(
            guide(&report, 5).cars[0].health,
            Some("silent_while_online")
        );
        assert_eq!(guide(&report, 5).cars[0].health_tone, "warn");
        assert_eq!(guide(&report, 4).cars[0].health, None);
    }

    #[test]
    fn validated_steps_hide_the_button_and_the_manual_text() {
        let report = build(&ready());
        for index in 0..=4 {
            let step = guide(&report, index);
            assert_eq!(step.state, "done", "step {index}");
            assert!(step.action.is_none(), "step {index} still has an action");
            assert!(step.manual.is_none(), "step {index} still has manual text");
        }
        assert_eq!((report.validated, report.required), (5, 5));
        assert!(report.show_disconnect);
        assert!(!guide(&report, 3).show_refresh);
        assert!(guide(&report, 5).optional);
        assert_eq!(guide(&report, 5).state, "todo");
        assert!(guide(&report, 5).action.is_none());
        let manual = guide(&report, 5).manual.as_ref().unwrap();
        assert!(manual.copies.iter().any(|copy| copy.value == "4443"));
        assert!(
            manual
                .copies
                .iter()
                .any(|copy| copy.value == "TELEMETRY_ENABLED=true")
        );
    }

    #[test]
    fn a_missing_prerequisite_blocks_the_step_and_hides_its_button() {
        let report = build(&super::sample_input());
        assert_eq!(guide(&report, 0).state, "done");
        assert!(guide(&report, 0).manual.is_none());
        assert_eq!(guide(&report, 1).state, "done");
        assert!(guide(&report, 1).manual.is_none());
        assert_eq!(guide(&report, 2).state, "todo");
        assert_eq!(guide(&report, 2).action, Some(GuideAction::RegisterPartner));
        assert_eq!(guide(&report, 3).state, "blocked");
        assert_eq!(
            (guide(&report, 3).detail, guide(&report, 3).needs),
            ("needs_step", Some(2))
        );
        assert!(guide(&report, 3).action.is_none());
        assert!(guide(&report, 3).manual.is_none());
        assert!(!guide(&report, 3).show_refresh);
        assert_eq!(guide(&report, 4).needs, Some(3));
        assert!(guide(&report, 4).action.is_none());
        assert_eq!(guide(&report, 5).needs, Some(4));
        assert!(guide(&report, 5).optional);
        assert_eq!((report.validated, report.required), (2, 5));
        assert!(!report.show_disconnect);
        assert_eq!(guide(&report, 4).id, "key");
    }

    #[test]
    fn an_unconfigured_app_shows_the_redirect_uri_and_blocks_the_partner_step() {
        let mut facts = super::sample_input();
        facts.client_configured = false;
        facts.client_id.clear();
        let report = build(&facts);
        assert_eq!(guide(&report, 1).state, "todo");
        let manual = guide(&report, 1).manual.as_ref().unwrap();
        assert!(
            manual
                .copies
                .iter()
                .any(|copy| copy.value == "https://logger.example/auth/callback")
        );
        assert!(
            manual
                .copies
                .iter()
                .any(|copy| copy.value == "logger.example")
        );
        assert_eq!(guide(&report, 2).state, "blocked");
        assert_eq!(guide(&report, 2).needs, Some(1));
        assert!(guide(&report, 2).action.is_none());
        assert!(report.revoke_url.is_none());
    }

    #[test]
    fn a_usable_account_can_disconnect_and_an_expiring_token_keeps_refresh() {
        let mut facts = ready();
        facts.fleet_expires = Some(facts.now + ChronoDuration::minutes(10));
        facts.refresh_failed = true;
        let report = build(&facts);
        assert_eq!(guide(&report, 3).state, "done");
        assert!(guide(&report, 3).show_refresh);
        assert!(guide(&report, 3).action.is_none());
        assert!(guide(&report, 3).expiring);
        assert!(guide(&report, 3).refresh_failed);
        assert!(report.show_disconnect);
        let revoke = report.revoke_url.unwrap();
        assert!(revoke.starts_with("https://auth.tesla.com/user/revoke/consent?"));
        assert!(revoke.contains("revoke_client_id=logger-app"));
        assert!(revoke.contains("back_url="));
        assert!(!revoke.contains("secret"));
    }

    #[test]
    fn an_expired_or_incomplete_token_is_an_error_and_offers_connect() {
        let mut facts = ready();
        facts.fleet_expires = Some(facts.now - ChronoDuration::minutes(1));
        let expired = build(&facts);
        assert_eq!(guide(&expired, 3).state, "error");
        assert_eq!(guide(&expired, 3).action, Some(GuideAction::Connect));
        assert!(guide(&expired, 3).show_refresh);
        assert!(guide(&expired, 3).manual.is_some());
        assert!(!expired.show_disconnect);
        assert_eq!(guide(&expired, 4).state, "blocked");

        facts.fleet_expires = Some(facts.now + ChronoDuration::hours(2));
        facts.scopes.retain(|scope| scope != "vehicle_cmds");
        facts.refresh_failed = false;
        let scopes = build(&facts);
        assert_eq!(guide(&scopes, 3).state, "error");
        assert_eq!(guide(&scopes, 3).missing_scopes, ["vehicle_cmds"]);
        assert_eq!(guide(&scopes, 3).action, Some(GuideAction::Connect));
        assert!(!guide(&scopes, 3).show_refresh);
        assert!(!scopes.show_disconnect);
    }

    #[test]
    fn the_virtual_key_link_is_hidden_once_every_car_is_paired() {
        let mut facts = ready();
        facts.vehicles.push(VehicleInput {
            id: 9,
            name: "Millenium".to_owned(),
            key: KeyState::Unpaired,
            skip_reason: None,
            config_pushed: false,
            last_message_age: None,
            health: None,
            health_tone: "",
        });
        let open = build(&facts);
        assert_eq!(guide(&open, 4).state, "todo");
        match &guide(&open, 4).action {
            Some(GuideAction::Pair { url, qr }) => {
                assert_eq!(url, "https://tesla.com/_ak/logger.example");
                assert!(qr.contains("<svg"));
                assert!(!qr.contains("https://"));
            }
            other => panic!("expected the pairing link, got {other:?}"),
        }
        assert!(guide(&open, 4).manual.is_some());
        assert_eq!(guide(&open, 4).cars[1].key, Some("unpaired"));

        facts.vehicles[1].key = KeyState::Paired;
        let paired = build(&facts);
        assert_eq!(guide(&paired, 4).state, "done");
        assert!(guide(&paired, 4).action.is_none());
        assert!(guide(&paired, 4).manual.is_none());
    }

    #[test]
    fn telemetry_is_optional_and_validated_only_after_a_message() {
        let mut facts = ready();
        facts.telemetry_enabled = true;
        facts.vehicles[0].config_pushed = true;
        facts.vehicles[0].last_message_age = Some(Duration::from_secs(30));
        let report = build(&facts);
        assert_eq!(guide(&report, 5).state, "done");
        assert!(guide(&report, 5).optional);
        assert!(guide(&report, 5).action.is_none());
        assert!(guide(&report, 5).manual.is_none());
        assert_eq!(guide(&report, 5).cars[0].message_age_s, Some(30));
        assert_eq!((report.validated, report.required), (5, 5));

        facts.vehicles[0].last_message_age = None;
        facts.vehicles[0].skip_reason = Some("missing_key".to_owned());
        let skipped = build(&facts);
        assert_eq!(guide(&skipped, 5).state, "error");
        assert_eq!(
            guide(&skipped, 5).action,
            Some(GuideAction::ResendTelemetry)
        );
        assert_eq!(guide(&skipped, 5).cars[0].config, Some("skipped"));
        assert_eq!(
            guide(&skipped, 5).cars[0].skip_reason.as_deref(),
            Some("missing_key")
        );
    }

    #[test]
    fn a_non_admin_gets_no_fleet_action() {
        let mut facts = ready();
        facts.is_admin = false;
        facts.telemetry_enabled = true;
        facts.fleet_expires = Some(Utc::now() + ChronoDuration::minutes(10));
        facts.refresh_failed = true;
        let report = build(&facts);
        assert!(!report.show_disconnect);
        assert!(!guide(&report, 3).show_refresh);
        assert_eq!(guide(&report, 5).action, None);

        facts.fleet_present = false;
        let report = build(&facts);
        assert_eq!(guide(&report, 3).state, "todo");
        assert_eq!(guide(&report, 3).action, None);
    }

    #[test]
    fn a_non_admin_does_not_get_the_partner_button_and_bad_domains_have_no_link() {
        let mut facts = super::sample_input();
        facts.is_admin = false;
        facts.public_key_published = false;
        let report = build(&facts);
        assert_eq!(guide(&report, 0).state, "error");
        assert!(guide(&report, 0).manual.is_some());
        assert_eq!(guide(&report, 1).state, "blocked");
        assert_eq!(guide(&report, 2).action, None);
        assert_eq!((report.validated, report.required), (0, 5));
        assert!(pairing_url("https://evil.example").is_none());
        assert!(pairing_url("localhost").is_none());
        assert!(disconnected_poll_wait("disconnected").is_some());
        assert!(disconnected_poll_wait("connected").is_none());
    }
}
