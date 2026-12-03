// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! View models the JSON API builds for the overview and the fleet.

use super::car::Look;
use super::format::Place;
use super::viz::MiniMapModel;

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
    /// `Charging` is charging. `Starting`, `Stopped`, `Complete`, and `NoPower`
    /// are plugged in, including while a charge session is open.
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
            // `Disconnected` is unplugged and must not stay charging.
            "charging" if charging != "disconnected" => Self::Charging,
            // `Disconnected` is unplugged. A stored `plugged_in` flag must not override it.
            _ if charging != "disconnected" && plugged_in == Some(true) => Self::Plugged,
            "online" | "charging" => Self::Parked,
            _ => Self::Unknown,
        }
    }
}

/// Live state for the car card on the overview. Values only: Tailsa words them.
#[derive(Default)]
pub(super) struct CarCard {
    pub look: Look,
    pub trim: Option<String>,
    pub status: Status,
    pub battery_pct: Option<f64>,
    pub limit_pct: Option<f64>,
    pub range_km: Option<f64>,
    pub speed_kmh: Option<f64>,
    pub charger_power_kw: Option<f64>,
    pub charge_energy_added_kwh: Option<f64>,
    pub time_to_full_s: Option<i64>,
    pub is_dc: Option<bool>,
    pub schedule: Option<super::format::Schedule>,
    pub locked: Option<bool>,
    pub inside_temp_c: Option<f64>,
    pub outside_temp_c: Option<f64>,
    pub odometer_km: Option<f64>,
    pub sentry: Option<bool>,
    pub software_version: Option<String>,
    /// The cable state is too old to trust.
    pub charge_unknown: bool,
    pub data_source: crate::telemetry_health::DataSource,
    pub map: MiniMapModel,
    pub place: Option<Place>,
    pub updated_iso: Option<String>,
}
