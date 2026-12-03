// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! View models the JSON API builds for the overview and the fleet.

use super::car::Look;
use super::format::Place;
use super::viz::MiniMapModel;

/// Words and an icon for a telemetry problem. Colour is not the only signal.
pub(super) struct StatusNotice {
    pub role: &'static str,
    pub icon: &'static str,
    pub text: String,
}

/// What the car is doing, from `vehicle_state`.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub(crate) enum Status {
    Driving,
    Charging,
    Plugged,
    Parked,
    Asleep,
    Offline,
    Updating,
    #[default]
    Unknown,
}

impl Status {
    /// `Charging` is "En charge". `Starting`, `Stopped`, `Complete`, and `NoPower`
    /// are plugged in ("Branchée"), including while a charge session is open.
    /// `Disconnected` stays parked. Sleep, offline, and a software update keep
    /// those labels.
    pub(crate) fn from(
        activity: Option<&str>,
        charging_state: Option<&str>,
        plugged_in: Option<bool>,
    ) -> Self {
        let charging = charging_state.unwrap_or("").trim().to_ascii_lowercase();
        let plugged_idle = matches!(
            charging.as_str(),
            "starting" | "complete" | "stopped" | "nopower"
        );
        match activity.unwrap_or("") {
            "driving" => Self::Driving,
            _ if charging == "charging" => Self::Charging,
            "updating" => Self::Updating,
            "asleep" => Self::Asleep,
            "offline" => Self::Offline,
            _ if plugged_idle => Self::Plugged,
            // An open session with no newer idle state is still charging.
            // `Disconnected` is unplugged and must not stay "En charge".
            "charging" if charging != "disconnected" => Self::Charging,
            // `Disconnected` is unplugged. A stored `plugged_in` flag must not override it.
            _ if charging != "disconnected" && plugged_in == Some(true) => Self::Plugged,
            "online" | "charging" => Self::Parked,
            _ => Self::Unknown,
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Driving => "En route",
            Self::Charging => "En charge",
            Self::Plugged => "Branchée",
            Self::Parked => "Garée",
            Self::Asleep => "Endormie",
            Self::Offline => "Hors ligne",
            Self::Updating => "Mise à jour",
            Self::Unknown => "État inconnu",
        }
    }
}

/// Live state for the car card on the overview.
#[derive(Default)]
pub(super) struct CarCard {
    pub look: Look,
    pub trim: Option<String>,
    pub status: Status,
    pub battery_pct: Option<f64>,
    pub limit_pct: Option<f64>,
    pub range: String,
    /// One line under the battery, such as the charging power and time to full.
    pub note: Option<String>,
    /// Charge schedule in the car's local clock. Hidden when absent.
    pub schedule: Option<String>,
    pub facts: Vec<(&'static str, String)>,
    pub map: MiniMapModel,
    pub place: Option<Place>,
    pub updated: String,
    pub updated_iso: Option<String>,
}

/// A recent drive or charge on the overview.
pub(super) struct Recent {
    pub id: i64,
    pub when: String,
    pub from: Option<String>,
    pub to: String,
    pub primary: String,
    pub secondary: String,
    pub open: bool,
}

pub(super) struct SettingRow {
    pub label: &'static str,
    pub value: String,
    pub source: &'static str,
}
