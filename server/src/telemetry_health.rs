// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Per-vehicle Fleet Telemetry health.
//!
//! Ok and Asleep are normal. Every other state is reported as a code that the
//! web app words, with a link to the connection page.

use std::time::Duration;

/// Online with no telemetry message for this long is silent, not merely asleep.
pub(crate) const SILENT_ONLINE: Duration = Duration::from_secs(180);

/// Why telemetry is or is not the live source for one vehicle.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum TelemetryHealth {
    Ok,
    Asleep,
    SilentWhileOnline,
    ConfigSkipped(String),
    ConfigMissing,
    RetryScheduled,
    ListenerError(String),
    TlsRejected { count: u64 },
}

/// Banner facts for a telemetry problem; Tailsa words them. `alert` selects
/// `role="alert"`, otherwise `role="status"`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HealthNotice {
    pub alert: bool,
    /// [`TelemetryHealth::code`].
    pub kind: &'static str,
    /// Tesla's skip reason code, or the receiver's error message.
    pub detail: Option<String>,
    /// Refused TLS handshakes.
    pub count: Option<u64>,
}

/// Where the live state comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DataSource {
    /// Fleet API polling (telemetry disabled).
    #[default]
    Polling,
    /// Fleet Telemetry.
    Telemetry,
    /// Telemetry is configured but not fresh: polling stands in.
    Fallback,
}

/// Inputs for [`classify`]. No VIN and no secret.
#[derive(Clone, Debug)]
pub(crate) struct HealthFacts<'a> {
    pub enabled: bool,
    pub asleep: bool,
    pub online: bool,
    pub message_age: Option<Duration>,
    pub configured: bool,
    pub skip_reason: Option<&'a str>,
    pub retry_scheduled: bool,
    pub listener_error: Option<&'a str>,
    pub tls_rejected: u64,
}

impl TelemetryHealth {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Asleep => "asleep",
            Self::SilentWhileOnline => "silent_while_online",
            Self::ConfigSkipped(_) => "config_skipped",
            Self::ConfigMissing => "config_missing",
            Self::RetryScheduled => "retry_scheduled",
            Self::ListenerError(_) => "listener_error",
            Self::TlsRejected { .. } => "tls_rejected",
        }
    }

    /// Tone of the state for a chip: `ok`, `warn` or `bad`.
    pub(crate) fn tone(&self) -> &'static str {
        match self {
            Self::Ok | Self::Asleep => "ok",
            Self::SilentWhileOnline | Self::ConfigMissing | Self::RetryScheduled => "warn",
            Self::ConfigSkipped(_) | Self::ListenerError(_) | Self::TlsRejected { .. } => "bad",
        }
    }

    /// Home and vehicle-card banner. Ok and Asleep stay quiet.
    pub(crate) fn notice(&self) -> Option<HealthNotice> {
        let (alert, detail, count) = match self {
            Self::Ok | Self::Asleep => return None,
            Self::SilentWhileOnline | Self::ConfigMissing | Self::RetryScheduled => {
                (false, None, None)
            }
            Self::ConfigSkipped(reason) | Self::ListenerError(reason) => {
                (true, Some(reason.clone()), None)
            }
            Self::TlsRejected { count } => (true, None, Some(*count)),
        };
        Some(HealthNotice {
            alert,
            kind: self.code(),
            detail,
            count,
        })
    }
}

pub(crate) fn classify(facts: &HealthFacts<'_>) -> TelemetryHealth {
    if !facts.enabled {
        return TelemetryHealth::Ok;
    }
    if let Some(message) = facts.listener_error.filter(|text| !text.is_empty()) {
        return TelemetryHealth::ListenerError(clip(message));
    }
    if facts.asleep {
        return TelemetryHealth::Asleep;
    }
    let recent = facts.message_age.is_some_and(|age| age < SILENT_ONLINE);
    if recent {
        return TelemetryHealth::Ok;
    }
    if facts.online && facts.tls_rejected > 0 {
        return TelemetryHealth::TlsRejected {
            count: facts.tls_rejected,
        };
    }
    if let Some(reason) = facts.skip_reason.filter(|text| !text.is_empty()) {
        return TelemetryHealth::ConfigSkipped(clip(reason));
    }
    if facts.retry_scheduled {
        return TelemetryHealth::RetryScheduled;
    }
    if !facts.configured {
        return TelemetryHealth::ConfigMissing;
    }
    let silent = facts.online && facts.message_age.is_none_or(|age| age >= SILENT_ONLINE);
    if silent {
        return TelemetryHealth::SilentWhileOnline;
    }
    TelemetryHealth::Ok
}

/// `telemetry` stays telemetry. A configured receiver that is not fresh is the fallback poll.
pub(crate) fn data_source(enabled: bool, reported: &str) -> DataSource {
    if !enabled {
        DataSource::Polling
    } else if reported == "telemetry" {
        DataSource::Telemetry
    } else {
        DataSource::Fallback
    }
}

fn clip(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars().take(80) {
        if ch.is_control() {
            continue;
        }
        out.push(ch);
    }
    out
}

/// Whether this disconnect belongs to the socket that is connected now.
pub(crate) fn disconnect_is_current(active: Option<&str>, event_id: &str) -> bool {
    match active {
        Some(active) => !active.is_empty() && active == event_id,
        None => event_id.is_empty(),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        DataSource, HealthFacts, SILENT_ONLINE, TelemetryHealth, classify, data_source,
        disconnect_is_current,
    };
    use std::time::Duration;

    fn facts() -> HealthFacts<'static> {
        HealthFacts {
            enabled: true,
            asleep: false,
            online: true,
            message_age: Some(Duration::from_secs(10)),
            configured: true,
            skip_reason: None,
            retry_scheduled: false,
            listener_error: None,
            tls_rejected: 0,
        }
    }

    #[test]
    fn asleep_is_normal_and_online_silence_is_not() {
        let mut asleep = facts();
        asleep.asleep = true;
        asleep.online = false;
        asleep.message_age = None;
        assert_eq!(classify(&asleep), TelemetryHealth::Asleep);
        assert!(classify(&asleep).notice().is_none());

        let mut silent = facts();
        silent.message_age = Some(SILENT_ONLINE + Duration::from_secs(1));
        assert_eq!(classify(&silent), TelemetryHealth::SilentWhileOnline);
        let notice = classify(&silent).notice().unwrap();
        assert!(!notice.alert);
        assert_eq!(notice.kind, "silent_while_online");
    }

    #[test]
    fn errors_use_an_alert_and_name_the_action() {
        let mut skipped = facts();
        skipped.message_age = None;
        skipped.skip_reason = Some("missing_key");
        skipped.configured = false;
        let health = classify(&skipped);
        assert_eq!(
            health,
            TelemetryHealth::ConfigSkipped("missing_key".to_owned())
        );
        let notice = health.notice().unwrap();
        assert!(notice.alert);
        assert_eq!(notice.detail.as_deref(), Some("missing_key"));

        let mut tls = facts();
        tls.message_age = None;
        tls.tls_rejected = 2;
        assert_eq!(classify(&tls), TelemetryHealth::TlsRejected { count: 2 });
    }

    #[test]
    fn polling_is_the_fallback_when_telemetry_is_enabled() {
        assert_eq!(data_source(false, "polling"), DataSource::Polling);
        assert_eq!(data_source(true, "telemetry"), DataSource::Telemetry);
        assert_eq!(data_source(true, "polling"), DataSource::Fallback);
    }

    #[test]
    fn an_old_socket_disconnect_does_not_clear_the_new_one() {
        assert!(!disconnect_is_current(Some("socket-2"), "socket-1"));
        assert!(disconnect_is_current(Some("socket-2"), "socket-2"));
        assert!(!disconnect_is_current(None, "socket-1"));
    }
}
