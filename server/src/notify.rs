// SPDX-License-Identifier: AGPL-3.0-only

//! Push notifications to ntfy or a JSON webhook.
//!
//! A [`Detector`] per vehicle watches the live state stream and turns transitions
//! into notices: charge complete, charge interrupted before the limit, battery
//! below a threshold, a software update available, and the car left unlocked
//! while parked. Each kind is sent at most once per [`REPEAT_GAP`] per vehicle.
//! Nothing is sent unless `NOTIFY_URL` is set.

use std::collections::HashMap;
use std::time::Duration;

use chrono::{DateTime, Utc};
use secrecy::{ExposeSecret, SecretString};
use serde::Serialize;
use tokio::sync::{broadcast, watch};

use crate::error::{AppError, redact_secrets};
use crate::lang::Lang;
use crate::persist::LiveEvent;

const REPEAT_GAP: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    ChargeComplete,
    ChargeInterrupted,
    LowBattery,
    SoftwareUpdate,
    LeftUnlocked,
}

impl Kind {
    pub(crate) const ALL: [Kind; 5] = [
        Kind::ChargeComplete,
        Kind::ChargeInterrupted,
        Kind::LowBattery,
        Kind::SoftwareUpdate,
        Kind::LeftUnlocked,
    ];

    pub(crate) fn name(self) -> &'static str {
        match self {
            Kind::ChargeComplete => "charge_complete",
            Kind::ChargeInterrupted => "charge_interrupted",
            Kind::LowBattery => "low_battery",
            Kind::SoftwareUpdate => "software_update",
            Kind::LeftUnlocked => "left_unlocked",
        }
    }

    fn tag(self) -> &'static str {
        match self {
            Kind::ChargeComplete => "white_check_mark",
            Kind::ChargeInterrupted => "warning",
            Kind::LowBattery => "battery",
            Kind::SoftwareUpdate => "arrow_up",
            Kind::LeftUnlocked => "unlock",
        }
    }

    fn priority(self) -> &'static str {
        match self {
            Kind::ChargeInterrupted | Kind::LeftUnlocked | Kind::LowBattery => "high",
            Kind::ChargeComplete | Kind::SoftwareUpdate => "default",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Ntfy,
    Webhook,
}

/// `NOTIFY_*` settings.
#[derive(Clone)]
pub(crate) struct NotifyConfig {
    pub url: Option<String>,
    pub target: Target,
    pub token: Option<SecretString>,
    pub kinds: Vec<Kind>,
    pub low_battery_pct: f64,
    pub unlocked_after: Duration,
    /// `NOTIFY_LANGUAGE`: language of the title and message (`en` by default, or `fr`).
    pub language: Lang,
}

impl NotifyConfig {
    pub(crate) fn from_map(
        map: &std::collections::BTreeMap<String, String>,
    ) -> Result<Self, AppError> {
        let get = |key: &str| {
            map.get(key)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let url = get("NOTIFY_URL");
        if let Some(url) = &url {
            let parsed =
                url::Url::parse(url).map_err(|_| AppError::message("NOTIFY_URL is not a URL"))?;
            if !matches!(parsed.scheme(), "https" | "http") {
                return Err(AppError::message("NOTIFY_URL must be http or https"));
            }
            if !parsed.username().is_empty() || parsed.password().is_some() {
                return Err(AppError::message(
                    "NOTIFY_URL must not include a password; use NOTIFY_TOKEN",
                ));
            }
        }
        let target = match get("NOTIFY_TARGET").as_deref() {
            None | Some("ntfy") => Target::Ntfy,
            Some("webhook") => Target::Webhook,
            Some(_) => return Err(AppError::message("NOTIFY_TARGET must be ntfy or webhook")),
        };
        let kinds = match get("NOTIFY_EVENTS") {
            None => Kind::ALL.to_vec(),
            Some(list) => list
                .split(',')
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(|name| {
                    Kind::ALL
                        .into_iter()
                        .find(|kind| kind.name() == name)
                        .ok_or_else(|| {
                            AppError::message(format!("NOTIFY_EVENTS: unknown event {name:?}"))
                        })
                })
                .collect::<Result<_, _>>()?,
        };
        let low_battery_pct = match get("NOTIFY_LOW_BATTERY_PCT") {
            None => 20.0,
            Some(text) => text
                .parse::<f64>()
                .ok()
                .filter(|pct| (0.0..=100.0).contains(pct))
                .ok_or_else(|| AppError::message("NOTIFY_LOW_BATTERY_PCT must be 0–100"))?,
        };
        let unlocked_after = match get("NOTIFY_UNLOCKED_AFTER_SECS") {
            None => Duration::from_secs(600),
            Some(text) => text
                .parse::<u64>()
                .ok()
                .filter(|secs| (60..=86_400).contains(secs))
                .map(Duration::from_secs)
                .ok_or_else(|| AppError::message("NOTIFY_UNLOCKED_AFTER_SECS must be 60–86400"))?,
        };
        let language = match get("NOTIFY_LANGUAGE") {
            None => Lang::En,
            Some(code) => Lang::parse(&code)
                .ok_or_else(|| AppError::message("NOTIFY_LANGUAGE must be en or fr"))?,
        };
        Ok(Self {
            language,
            url,
            target,
            token: get("NOTIFY_TOKEN").map(SecretString::from),
            kinds,
            low_battery_pct,
            unlocked_after,
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Notice {
    pub kind: Kind,
    pub title: String,
    pub message: String,
}

/// Transition detector for one vehicle.
#[derive(Default)]
pub(crate) struct Detector {
    charging_state: Option<String>,
    battery: Option<f64>,
    update_status: Option<String>,
    unlocked_since: Option<DateTime<Utc>>,
    unlocked_notified: bool,
    last_sent: HashMap<Kind, DateTime<Utc>>,
}

fn label(event: &LiveEvent, lang: Lang) -> String {
    event
        .name
        .clone()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| lang.pick("The car", "La voiture").to_owned())
}

/// `Ellie: charge complete` / `Ellie : charge terminée`.
fn title(lang: Lang, name: &str, what: (&str, &str)) -> String {
    match lang {
        Lang::En => format!("{name}: {}", what.0),
        Lang::Fr => format!("{name} : {}", what.1),
    }
}

impl Notice {
    /// The notification `notify-test` sends.
    pub(crate) fn test(lang: Lang) -> Self {
        Self {
            kind: Kind::ChargeComplete,
            title: title(lang, "tesla-logger", ("test", "test")),
            message: lang
                .pick("Notifications work.", "Les notifications fonctionnent.")
                .to_owned(),
        }
    }
}

impl Detector {
    pub(crate) fn observe(
        &mut self,
        event: &LiveEvent,
        config: &NotifyConfig,
        now: DateTime<Utc>,
    ) -> Vec<Notice> {
        let lang = config.language;
        let pct = |value: f64| lang.percent(value);
        let name = label(event, lang);
        let mut found = Vec::new();

        let charging_now = event.charging_state.clone();
        if let (Some(before), Some(after)) = (&self.charging_state, &charging_now) {
            if before == "Charging" && after == "Complete" {
                let message = match (lang, event.battery_level) {
                    (Lang::En, Some(level)) => format!("Charge complete at {}.", pct(level)),
                    (Lang::Fr, Some(level)) => format!("Charge terminée à {}.", pct(level)),
                    (_, None) => lang.pick("Charge complete.", "Charge terminée.").to_owned(),
                };
                found.push(Notice {
                    kind: Kind::ChargeComplete,
                    title: title(lang, &name, ("charge complete", "charge terminée")),
                    message,
                });
            }
            let below_limit = match (event.battery_level, event.charge_limit_soc) {
                (Some(level), Some(limit)) => level + 1.0 < limit,
                _ => false,
            };
            if before == "Charging"
                && matches!(after.as_str(), "Stopped" | "Disconnected")
                && below_limit
            {
                found.push(Notice {
                    kind: Kind::ChargeInterrupted,
                    title: title(lang, &name, ("charge interrupted", "charge interrompue")),
                    message: {
                        let level = pct(event.battery_level.unwrap_or_default());
                        let limit = pct(event.charge_limit_soc.unwrap_or_default());
                        match lang {
                            Lang::En => format!("Charging stopped at {level} (limit {limit})."),
                            Lang::Fr => {
                                format!("La charge s'est arrêtée à {level} (limite {limit}).")
                            }
                        }
                    },
                });
            }
        }
        if charging_now.is_some() {
            self.charging_state = charging_now;
        }

        if let Some(level) = event.battery_level {
            let threshold = config.low_battery_pct;
            let charging = self.charging_state.as_deref() == Some("Charging");
            if threshold > 0.0
                && !charging
                && level < threshold
                && self.battery.is_some_and(|before| before >= threshold)
            {
                found.push(Notice {
                    kind: Kind::LowBattery,
                    title: title(lang, &name, ("low battery", "batterie faible")),
                    message: match lang {
                        Lang::En => {
                            format!("Battery at {} (threshold {}).", pct(level), pct(threshold))
                        }
                        Lang::Fr => {
                            format!("Batterie à {} (seuil {}).", pct(level), pct(threshold))
                        }
                    },
                });
            }
            self.battery = Some(level);
        }

        if let Some(status) = event.update_status.clone() {
            let status = status.trim().to_ascii_lowercase();
            let interesting = matches!(status.as_str(), "available" | "scheduled");
            if interesting
                && self.update_status.as_deref() != Some(status.as_str())
                && self.update_status.is_some()
            {
                found.push(Notice {
                    kind: Kind::SoftwareUpdate,
                    title: title(lang, &name, ("update available", "mise à jour disponible")),
                    message: lang
                        .pick(
                            "A software update is available.",
                            "Une mise à jour logicielle est disponible.",
                        )
                        .to_owned(),
                });
            }
            self.update_status = Some(status);
        }

        match (event.locked, event.activity) {
            (Some(false), activity) if activity != "driving" => {
                let since = *self.unlocked_since.get_or_insert(now);
                let elapsed = (now - since).to_std().unwrap_or_default();
                if !self.unlocked_notified && elapsed >= config.unlocked_after {
                    self.unlocked_notified = true;
                    found.push(Notice {
                        kind: Kind::LeftUnlocked,
                        title: title(lang, &name, ("left unlocked", "non verrouillée")),
                        message: {
                            let minutes = elapsed.as_secs() / 60;
                            match lang {
                                Lang::En => format!(
                                    "The car is parked and has been unlocked for {minutes} min."
                                ),
                                Lang::Fr => format!(
                                    "La voiture est à l'arrêt et déverrouillée depuis {minutes} min."
                                ),
                            }
                        },
                    });
                }
            }
            (Some(_), _) | (None, "driving") => {
                self.unlocked_since = None;
                self.unlocked_notified = false;
            }
            (None, _) => {}
        }

        found.retain(|notice| {
            config.kinds.contains(&notice.kind)
                && self
                    .last_sent
                    .get(&notice.kind)
                    .is_none_or(|at| (now - *at).to_std().unwrap_or_default() >= REPEAT_GAP)
        });
        for notice in &found {
            self.last_sent.insert(notice.kind, now);
        }
        found
    }
}

#[derive(Serialize)]
struct WebhookBody<'a> {
    event: &'static str,
    vehicle_id: i64,
    vehicle: &'a str,
    title: &'a str,
    message: &'a str,
    at: DateTime<Utc>,
}

pub(crate) struct Sender {
    http: reqwest::Client,
    config: NotifyConfig,
}

impl Sender {
    pub(crate) fn new(config: NotifyConfig) -> Result<Self, AppError> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .user_agent(concat!("tesla-logger/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|err| AppError::message(err.to_string()))?;
        Ok(Self { http, config })
    }

    pub(crate) async fn send(
        &self,
        vehicle_id: i64,
        vehicle: &str,
        notice: &Notice,
    ) -> Result<(), AppError> {
        let Some(url) = &self.config.url else {
            return Ok(());
        };
        let mut request = self.http.post(url);
        if let Some(token) = &self.config.token {
            request = request.bearer_auth(token.expose_secret());
        }
        request = match self.config.target {
            Target::Ntfy => request
                .header("Title", encode_header(&notice.title))
                .header("Tags", notice.kind.tag())
                .header("Priority", notice.kind.priority())
                .body(notice.message.clone()),
            Target::Webhook => request.json(&WebhookBody {
                event: notice.kind.name(),
                vehicle_id,
                vehicle,
                title: &notice.title,
                message: &notice.message,
                at: Utc::now(),
            }),
        };
        let response = request
            .send()
            .await
            .map_err(|err| AppError::message(redact_secrets(&err.to_string())))?;
        if !response.status().is_success() {
            return Err(AppError::message(format!(
                "notification endpoint answered {}",
                response.status()
            )));
        }
        Ok(())
    }
}

/// ntfy reads RFC 2047 encoded words in headers; plain ASCII passes as is.
fn encode_header(value: &str) -> String {
    if value.is_ascii() {
        return value.to_owned();
    }
    use base64::Engine;
    format!(
        "=?UTF-8?B?{}?=",
        base64::engine::general_purpose::STANDARD.encode(value.as_bytes())
    )
}

/// Watches live events until shutdown and sends notices.
pub(crate) async fn run(
    config: NotifyConfig,
    mut events: broadcast::Receiver<LiveEvent>,
    mut shutdown: watch::Receiver<bool>,
) {
    if config.url.is_none() {
        return;
    }
    let sender = match Sender::new(config.clone()) {
        Ok(sender) => sender,
        Err(err) => {
            tracing::warn!(error = %err, "notifications disabled");
            return;
        }
    };
    tracing::info!(events = ?config.kinds, "notifications enabled");
    let mut detectors: HashMap<i64, Detector> = HashMap::new();
    loop {
        tokio::select! {
            _ = shutdown.changed() => return,
            received = events.recv() => match received {
                Ok(event) => {
                    let notices = detectors
                        .entry(event.vehicle_id)
                        .or_default()
                        .observe(&event, &config, Utc::now());
                    let vehicle = label(&event, config.language);
                    for notice in notices {
                        match sender.send(event.vehicle_id, &vehicle, &notice).await {
                            Ok(()) => tracing::info!(event = notice.kind.name(), vehicle_id = event.vehicle_id, "notification sent"),
                            Err(err) => tracing::warn!(event = notice.kind.name(), error = %err, "notification failed"),
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::warn!(skipped, "notifications lagged behind live events");
                }
                Err(broadcast::error::RecvError::Closed) => return,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> NotifyConfig {
        NotifyConfig::from_map(&std::collections::BTreeMap::new()).unwrap()
    }

    fn event() -> LiveEvent {
        LiveEvent {
            kind: "state",
            vehicle_id: 1,
            vin: "5YJ".to_owned(),
            name: Some("Ellie".to_owned()),
            activity: "online",
            ..LiveEvent::default()
        }
    }

    fn at(minutes: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000 + minutes * 60, 0).unwrap()
    }

    #[test]
    fn a_finished_charge_is_announced_once() {
        let mut detector = Detector::default();
        let mut ev = event();
        ev.charging_state = Some("Charging".into());
        ev.battery_level = Some(70.0);
        assert_eq!(detector.observe(&ev, &config(), at(0)), []);
        ev.charging_state = Some("Complete".into());
        ev.battery_level = Some(80.0);
        let notices = detector.observe(&ev, &config(), at(1));
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].kind, Kind::ChargeComplete);
        assert_eq!(notices[0].title, "Ellie: charge complete");
        assert_eq!(notices[0].message, "Charge complete at 80%.");
        assert_eq!(detector.observe(&ev, &config(), at(2)), []);
    }

    #[test]
    fn notifications_can_be_written_in_french() {
        let mut map = std::collections::BTreeMap::new();
        map.insert("NOTIFY_LANGUAGE".to_owned(), "fr".to_owned());
        let french = NotifyConfig::from_map(&map).unwrap();
        let mut detector = Detector::default();
        let mut ev = event();
        ev.charging_state = Some("Charging".into());
        detector.observe(&ev, &french, at(0));
        ev.charging_state = Some("Complete".into());
        ev.battery_level = Some(80.0);
        let notices = detector.observe(&ev, &french, at(1));
        assert_eq!(notices[0].title, "Ellie : charge terminée");
        assert_eq!(notices[0].message, "Charge terminée à 80\u{202f}%.");
        map.insert("NOTIFY_LANGUAGE".to_owned(), "de".to_owned());
        assert!(NotifyConfig::from_map(&map).is_err());
        assert_eq!(Notice::test(Lang::En).message, "Notifications work.");
    }

    #[test]
    fn a_charge_stopped_below_the_limit_is_an_interruption() {
        let mut detector = Detector::default();
        let mut ev = event();
        ev.charging_state = Some("Charging".into());
        ev.charge_limit_soc = Some(80.0);
        ev.battery_level = Some(55.0);
        detector.observe(&ev, &config(), at(0));
        ev.charging_state = Some("Stopped".into());
        let notices = detector.observe(&ev, &config(), at(1));
        assert_eq!(notices[0].kind, Kind::ChargeInterrupted);
    }

    #[test]
    fn low_battery_fires_on_the_crossing_not_while_charging() {
        let mut detector = Detector::default();
        let mut ev = event();
        ev.battery_level = Some(21.0);
        detector.observe(&ev, &config(), at(0));
        ev.battery_level = Some(19.0);
        assert_eq!(
            detector.observe(&ev, &config(), at(1))[0].kind,
            Kind::LowBattery
        );
        ev.battery_level = Some(18.0);
        assert_eq!(detector.observe(&ev, &config(), at(30)), []);

        let mut charging = Detector::default();
        ev.charging_state = Some("Charging".into());
        ev.battery_level = Some(21.0);
        charging.observe(&ev, &config(), at(0));
        ev.battery_level = Some(19.0);
        assert_eq!(charging.observe(&ev, &config(), at(1)), []);
    }

    #[test]
    fn unlocked_while_parked_waits_for_the_delay_and_resets_when_locked() {
        let mut detector = Detector::default();
        let mut ev = event();
        ev.locked = Some(false);
        assert_eq!(detector.observe(&ev, &config(), at(0)), []);
        assert_eq!(detector.observe(&ev, &config(), at(5)), []);
        assert_eq!(
            detector.observe(&ev, &config(), at(11))[0].kind,
            Kind::LeftUnlocked
        );
        assert_eq!(detector.observe(&ev, &config(), at(12)), []);
        ev.locked = Some(true);
        detector.observe(&ev, &config(), at(13));
        ev.locked = Some(false);
        assert_eq!(detector.observe(&ev, &config(), at(14)), []);
        assert_eq!(
            detector.observe(&ev, &config(), at(30))[0].kind,
            Kind::LeftUnlocked
        );
    }

    #[test]
    fn a_new_update_status_is_announced_but_not_the_first_one_seen() {
        let mut detector = Detector::default();
        let mut ev = event();
        ev.update_status = Some(String::new());
        detector.observe(&ev, &config(), at(0));
        ev.update_status = Some("available".into());
        assert_eq!(
            detector.observe(&ev, &config(), at(1))[0].kind,
            Kind::SoftwareUpdate
        );

        let mut fresh = Detector::default();
        assert_eq!(fresh.observe(&ev, &config(), at(0)), []);
    }

    #[test]
    fn events_can_be_filtered_and_bad_settings_are_rejected() {
        let mut map = std::collections::BTreeMap::new();
        map.insert("NOTIFY_EVENTS".to_owned(), "low_battery".to_owned());
        let only_low = NotifyConfig::from_map(&map).unwrap();
        let mut detector = Detector::default();
        let mut ev = event();
        ev.charging_state = Some("Charging".into());
        detector.observe(&ev, &only_low, at(0));
        ev.charging_state = Some("Complete".into());
        assert_eq!(detector.observe(&ev, &only_low, at(1)), []);

        for (key, value) in [
            ("NOTIFY_EVENTS", "everything"),
            ("NOTIFY_URL", "ftp://example.com"),
            ("NOTIFY_URL", "https://user:pw@ntfy.sh/topic"),
            ("NOTIFY_TARGET", "telegram"),
            ("NOTIFY_LOW_BATTERY_PCT", "150"),
        ] {
            let mut bad = std::collections::BTreeMap::new();
            bad.insert(key.to_owned(), value.to_owned());
            assert!(NotifyConfig::from_map(&bad).is_err(), "{key}={value}");
        }
    }

    #[test]
    fn non_ascii_titles_are_encoded_for_ntfy() {
        assert_eq!(encode_header("Ellie"), "Ellie");
        assert!(encode_header("Ellie : charge terminée").starts_with("=?UTF-8?B?"));
        assert_eq!(
            encode_header("Ellie: charge complete"),
            "Ellie: charge complete"
        );
    }
}
