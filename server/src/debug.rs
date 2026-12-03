// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Operator diagnostics: subsystem status, recent Fleet calls and app logs, served to
//! admins as JSON by `GET /api/v1/debug`.
//!
//! Events are redacted before they are stored. Access tokens, refresh tokens, and VINs are not
//! kept in the ring buffer.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Utc};
use tokio::sync::broadcast;

use crate::config::Config;
use crate::logs::{LogBuffer, redact_debug_text};

const EVENT_CAP: usize = 400;

#[derive(Clone)]
pub(crate) struct DebugBoard {
    inner: Arc<Mutex<DebugState>>,
    wake: broadcast::Sender<()>,
    logs: LogBuffer,
}

struct DebugState {
    next_id: u64,
    events: VecDeque<DebugEvent>,
    fleet: FleetSlot,
    fleet_token: TokenSlot,
    mqtt: ServiceSlot,
    telemetry: ServiceSlot,
}

#[derive(Clone, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct DebugEvent {
    pub id: u64,
    pub at: DateTime<Utc>,
    pub direction: String,
    pub kind: String,
    pub text: String,
}

/// State of a background service (MQTT, Fleet Telemetry).
#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct ServiceJson {
    pub state: String,
    pub detail: Option<String>,
    pub since: Option<DateTime<Utc>>,
}

/// Everything the board knows, already redacted.
#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct DebugSnapshot {
    pub fleet_last_poll_at: Option<DateTime<Utc>>,
    pub fleet_last_status: Option<u16>,
    pub fleet_last_error: Option<String>,
    /// Poll intervals in seconds: driving, charging, parked, asleep.
    pub poll_intervals_s: [u64; 4],
    pub budget_banner: Option<String>,
    pub token_present: Option<bool>,
    pub token_readable: bool,
    pub token_expires_at: Option<DateTime<Utc>>,
    pub token_last_refresh_at: Option<DateTime<Utc>>,
    pub token_last_refresh_ok: Option<bool>,
    pub token_last_refresh_error: Option<String>,
    pub mqtt: ServiceJson,
    pub telemetry: ServiceJson,
    /// Most recent last.
    pub events: Vec<DebugEvent>,
}

struct FleetSlot {
    last_poll_at: Option<DateTime<Utc>>,
    last_status: Option<u16>,
    last_error: Option<String>,
    drive: Duration,
    charge: Duration,
    parked: Duration,
    asleep: Duration,
    budget_banner: Option<String>,
}

struct TokenSlot {
    present: Option<bool>,
    readable: bool,
    expires_at: Option<DateTime<Utc>>,
    last_refresh_at: Option<DateTime<Utc>>,
    last_refresh_ok: Option<bool>,
    last_refresh_error: Option<String>,
}

struct ServiceSlot {
    state: String,
    detail: Option<String>,
    since: Option<DateTime<Utc>>,
}

impl Default for DebugState {
    fn default() -> Self {
        Self {
            next_id: 1,
            events: VecDeque::new(),
            fleet: FleetSlot {
                last_poll_at: None,
                last_status: None,
                last_error: None,
                drive: Duration::ZERO,
                charge: Duration::ZERO,
                parked: Duration::ZERO,
                asleep: Duration::ZERO,
                budget_banner: None,
            },
            fleet_token: TokenSlot::unknown(),
            mqtt: ServiceSlot::new("disabled"),
            telemetry: ServiceSlot::new("disabled"),
        }
    }
}

impl TokenSlot {
    fn unknown() -> Self {
        Self {
            present: None,
            readable: true,
            expires_at: None,
            last_refresh_at: None,
            last_refresh_ok: None,
            last_refresh_error: None,
        }
    }
}

impl ServiceSlot {
    fn new(state: &str) -> Self {
        Self {
            state: state.to_owned(),
            detail: None,
            since: None,
        }
    }
}

impl DebugBoard {
    pub(crate) fn new(logs: LogBuffer) -> Self {
        let (wake, _) = broadcast::channel(32);
        Self {
            inner: Arc::new(Mutex::new(DebugState::default())),
            wake,
            logs,
        }
    }

    pub(crate) fn apply_config(&self, config: &Config) {
        {
            let mut guard = self.lock();
            guard.fleet.drive = config.drive_fallback_poll;
            guard.fleet.charge = config.charge_poll;
            guard.fleet.parked = config.parked_poll;
            guard.fleet.asleep = config.asleep_poll;
        }
        if config.mqtt_enabled {
            self.set_mqtt("connecting", None);
        } else {
            self.set_mqtt("disabled", None);
        }
        if config.telemetry_enabled {
            self.set_telemetry("connecting", None);
        } else {
            self.set_telemetry("disabled", None);
        }
    }

    pub(crate) fn record_poll(
        &self,
        method: &str,
        path: &str,
        status: Option<u16>,
        elapsed: Duration,
        summary: &str,
    ) {
        let summary = self.scrub(summary);
        let status_text = status.map_or_else(|| "none".to_owned(), |code| code.to_string());
        let text = format!(
            "{method} {path} status={status_text} {} {summary}",
            fmt_elapsed(elapsed)
        );
        let failed = !matches!(status, Some(code) if (200..300).contains(&code));
        {
            let mut guard = self.lock();
            guard.fleet.last_poll_at = Some(Utc::now());
            guard.fleet.last_status = status;
            if failed {
                guard.fleet.last_error = Some(summary);
            }
            push_event(&mut guard, "poll", "poll", text);
        }
        self.notify();
    }

    pub(crate) fn token_saved(&self, expires: SystemTime) {
        {
            let mut guard = self.lock();
            let slot = &mut guard.fleet_token;
            slot.present = Some(true);
            slot.readable = true;
            slot.expires_at = system_to_utc(expires);
            slot.last_refresh_at = Some(Utc::now());
            slot.last_refresh_ok = Some(true);
            slot.last_refresh_error = None;
        }
        self.notify();
    }

    pub(crate) fn token_failed(&self, message: &str) {
        let message = self.scrub(message);
        {
            let mut guard = self.lock();
            let slot = &mut guard.fleet_token;
            slot.last_refresh_at = Some(Utc::now());
            slot.last_refresh_ok = Some(false);
            slot.last_refresh_error = Some(message);
        }
        self.notify();
    }

    pub(crate) fn set_mqtt(&self, state: &str, detail: Option<String>) {
        self.set_service(true, state, detail);
    }

    pub(crate) fn set_telemetry(&self, state: &str, detail: Option<String>) {
        self.set_service(false, state, detail);
    }

    /// Operator banner when `vehicle_data` is stopped. `None` clears it.
    pub(crate) fn set_budget_banner(&self, text: Option<&str>) {
        let text = text.map(str::to_owned);
        {
            let mut guard = self.lock();
            if guard.fleet.budget_banner == text {
                return;
            }
            guard.fleet.budget_banner = text;
        }
        self.notify();
    }

    pub(crate) fn snapshot(&self) -> DebugSnapshot {
        let guard = self.lock();
        let service = |slot: &ServiceSlot| ServiceJson {
            state: slot.state.clone(),
            detail: slot.detail.clone(),
            since: slot.since,
        };
        DebugSnapshot {
            fleet_last_poll_at: guard.fleet.last_poll_at,
            fleet_last_status: guard.fleet.last_status,
            fleet_last_error: guard.fleet.last_error.clone(),
            poll_intervals_s: [
                guard.fleet.drive.as_secs(),
                guard.fleet.charge.as_secs(),
                guard.fleet.parked.as_secs(),
                guard.fleet.asleep.as_secs(),
            ],
            budget_banner: guard.fleet.budget_banner.clone(),
            token_present: guard.fleet_token.present,
            token_readable: guard.fleet_token.readable,
            token_expires_at: guard.fleet_token.expires_at,
            token_last_refresh_at: guard.fleet_token.last_refresh_at,
            token_last_refresh_ok: guard.fleet_token.last_refresh_ok,
            token_last_refresh_error: guard.fleet_token.last_refresh_error.clone(),
            mqtt: service(&guard.mqtt),
            telemetry: service(&guard.telemetry),
            events: guard.events.iter().cloned().collect(),
        }
    }

    #[cfg(test)]
    pub(crate) fn joined(&self) -> String {
        self.lock()
            .events
            .iter()
            .map(|event| event.text.clone())
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn set_service(&self, mqtt: bool, state: &str, detail: Option<String>) {
        let detail = detail.map(|text| self.scrub(&text));
        {
            let mut guard = self.lock();
            let slot = if mqtt {
                &mut guard.mqtt
            } else {
                &mut guard.telemetry
            };
            if slot.state != state {
                slot.since = Some(Utc::now());
            }
            state.clone_into(&mut slot.state);
            slot.detail = detail;
        }
        self.notify();
    }

    fn scrub(&self, text: &str) -> String {
        let secrets = self.logs.secret_list();
        truncate(redact_debug_text(text, &secrets), 500)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, DebugState> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn notify(&self) {
        let _ = self.wake.send(());
    }
}

fn push_event(guard: &mut DebugState, direction: &str, kind: &str, text: String) {
    while guard.events.len() >= EVENT_CAP {
        guard.events.pop_front();
    }
    let id = guard.next_id;
    guard.next_id = guard.next_id.saturating_add(1);
    guard.events.push_back(DebugEvent {
        id,
        at: Utc::now(),
        direction: direction.to_owned(),
        kind: kind.to_owned(),
        text,
    });
}

fn system_to_utc(time: SystemTime) -> Option<DateTime<Utc>> {
    let Ok(duration) = time.duration_since(UNIX_EPOCH) else {
        return None;
    };
    let secs = i64::try_from(duration.as_secs()).ok()?;
    DateTime::<Utc>::from_timestamp(secs, duration.subsec_nanos())
}

fn fmt_elapsed(duration: Duration) -> String {
    let ms = duration.as_millis();
    if ms < 10_000 {
        format!("{ms}ms")
    } else {
        format!("{}s", duration.as_secs())
    }
}

fn truncate(text: String, max: usize) -> String {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

#[cfg(test)]
mod tests {
    use super::DebugBoard;
    use crate::logs::LogBuffer;

    #[test]
    fn debug_events_redact_authorization_and_vin() {
        let board = DebugBoard::new(LogBuffer::new(4));
        board.record_poll(
            "GET",
            "/api/1/vehicles",
            Some(401),
            std::time::Duration::from_millis(12),
            "Authorization: Bearer bearer-secret-value vin=5YJ3E1EA7KF000001",
        );
        let text = board.joined();
        assert!(!text.contains("bearer-secret-value"), "{text}");
        assert!(!text.contains("5YJ3E1EA7KF000001"), "{text}");
    }

    #[test]
    fn the_snapshot_carries_the_budget_banner_and_events() {
        let board = DebugBoard::new(LogBuffer::new(4));
        board.set_budget_banner(Some(
            "vehicle_data is paused: the daily Fleet API cap is reached.",
        ));
        board.record_poll(
            "GET",
            "/api/1/vehicles",
            Some(200),
            std::time::Duration::from_millis(5),
            "ok",
        );
        let snapshot = board.snapshot();
        assert!(
            snapshot
                .budget_banner
                .unwrap()
                .contains("daily Fleet API cap")
        );
        assert_eq!(snapshot.events.len(), 1);
        assert_eq!(snapshot.fleet_last_status, Some(200));
        board.set_budget_banner(None);
        assert_eq!(board.snapshot().budget_banner, None);
    }
}
