// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Fleet Telemetry push ingestion.
//!
//! This is off unless `TELEMETRY_ENABLED` is set. Records are folded into the
//! last observation for the VIN and archived by [`crate::ingest::apply_for_vin`].
//! A fresh stream suppresses billable `vehicle_data` polls so the two sources
//! do not fight over the same drive. Polling remains the path that notices sleep.

use std::collections::HashMap;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use tesla_fleet_telemetry::proto::vehicle_connectivity::ConnectivityEvent;
use tesla_fleet_telemetry::proto::vehicle_data::{
    CableType, ChargePortLatchValue, ChargingState, DetailedChargeStateValue, DistanceUnit,
    FastCharger, Field, HvacPowerState, ScheduledChargingModeValue, SentryModeState, ShiftState,
    WindowState,
};
use tesla_fleet_telemetry::{
    ClientCa, DatumValue, Decoded, DecodedDatum, FieldKey, IncomingRecord, ServerConfig,
    TelemetryServer, TypedEnum, VehicleData,
};
use tokio::sync::watch;

use crate::config::Config;
use crate::debug::DebugBoard;
use crate::error::AppError;
use crate::ingest::{Archive, apply_for_vin};
use crate::persist::{VehicleIdentity, resting_observation};
use crate::state::{Observation, Presence, refresh_plugged_in, sanitize_charger_type};
use crate::units::{miles_to_km, speed_to_kmh};

/// Signals the logger asks the car to stream when telemetry is configured.
///
/// Numeric fields carry a `minimum_delta` so a parked car does not publish on
/// every sample. A field is sent only when its value changed and its `interval_seconds`
/// elapsed, so the interval is the longest the screens can lag behind the car: one second for
/// the speed and the gear, three for the position, five to ten for the charge and the
/// readings (the car also batches what it sends in 500 ms buckets). `DetailedChargeState` and the charge-schedule fields from the
/// plugged-in status are included. `ChargeState` stays for older firmware.
/// `Soc` is sent as soon as it moved by a tenth of a point (the screens show whole percents, and
/// a point is minutes of an AC charge), at most every ten seconds.
/// `Odometer`, `Soc`, `RatedRange` and `IdealBatteryRange` are re-sent every five minutes: the car only
/// publishes a change, so a reconnect or a logger restart would otherwise leave
/// them empty. `RatedRange` gives the drive energy (range used × efficiency);
/// `PackVoltage` × `PackCurrent` gives the drive power.
/// `InsideTemp` and `OutsideTemp` (°C) are re-sent every two minutes, within
/// [`crate::temps::MAX_AGE`], so the drive points between two changes keep them.
/// `DCChargingEnergyIn` is the battery-side session counter, the telemetry
/// equivalent of `charge_energy_added`, for AC and DC charging alike.
/// `Version` is the installed vehicle firmware, re-sent after a reconnect.
/// Control states streamed without deadband (see [`subscription`]).
const CONTROL_FIELDS: [&str; 10] = [
    "HvacPower",
    "Locked",
    "SentryMode",
    "DoorState",
    "FdWindow",
    "FpWindow",
    "RdWindow",
    "RpWindow",
    "PreconditioningEnabled",
    "BatteryHeaterOn",
];

/// Every field [`subscription`] asks for. An installed config missing one of them is sent again.
pub(crate) const SUBSCRIBED_FIELDS: [&str; 37] = [
    "DetailedChargeState",
    "ChargeState",
    "Gear",
    "Location",
    "GpsHeading",
    "Odometer",
    "Soc",
    "RatedRange",
    "IdealBatteryRange",
    "VehicleSpeed",
    "ChargeLimitSoc",
    "ScheduledChargingStartTime",
    "ScheduledChargingMode",
    "ScheduledDepartureTime",
    "ChargePortLatch",
    "ChargingCableType",
    "FastChargerType",
    "ChargePortDoorOpen",
    "TimeToFullCharge",
    "ACChargingPower",
    "DCChargingPower",
    "DCChargingEnergyIn",
    "PackVoltage",
    "PackCurrent",
    "InsideTemp",
    "OutsideTemp",
    "Version",
    "HvacPower",
    "Locked",
    "SentryMode",
    "DoorState",
    "FdWindow",
    "FpWindow",
    "RdWindow",
    "RpWindow",
    "PreconditioningEnabled",
    "BatteryHeaterOn",
];

pub(crate) fn subscription(
    hostname: &str,
    port: u16,
    ca_pem: &str,
    vins: &[String],
) -> Result<tesla_fleet_api::FleetTelemetryConfigRequest, AppError> {
    use tesla_fleet_telemetry::FleetTelemetryConfig;
    let ca = crate::telemetry_config::ca_chain_pem(ca_pem);
    let config = FleetTelemetryConfig::builder(hostname, port, ca)
        .field_with("DetailedChargeState", pace(5, None, Some(900)))
        .field_with("ChargeState", pace(5, None, Some(900)))
        .field_with("Gear", pace(1, None, Some(60)))
        .field_with("Location", pace(3, Some(5.0), None))
        // Heading of the car (degrees, 0 = north, clockwise), for the arrow of the overview
        // marker. Only sent when it changed by 5°, so a straight road or a parked car is quiet.
        .field_with("GpsHeading", pace(2, Some(5.0), None))
        .field_with("Odometer", pace(10, Some(0.1), Some(300)))
        .field_with("Soc", pace(10, Some(0.1), Some(300)))
        .field_with("RatedRange", pace(10, Some(0.5), Some(300)))
        .field_with("IdealBatteryRange", pace(10, Some(0.5), Some(300)))
        .field_with("VehicleSpeed", pace(1, Some(0.1), None))
        .field_with("ChargeLimitSoc", pace(10, Some(1.0), None))
        .field_with("ScheduledChargingStartTime", pace(300, None, Some(3600)))
        .field_with("ScheduledChargingMode", pace(300, None, Some(3600)))
        .field_with("ScheduledDepartureTime", pace(300, None, Some(3600)))
        .field_with("ChargePortLatch", pace(10, None, Some(900)))
        .field_with("ChargingCableType", pace(10, None, Some(900)))
        .field_with("FastChargerType", pace(10, None, Some(900)))
        .field_with("ChargePortDoorOpen", pace(10, None, Some(900)))
        .field_with("TimeToFullCharge", pace(30, Some(0.1), None))
        .field_with("ACChargingPower", pace(5, Some(0.5), None))
        .field_with("DCChargingPower", pace(5, Some(0.5), None))
        .field_with("DCChargingEnergyIn", pace(10, Some(0.1), Some(300)))
        .field_with("PackVoltage", pace(60, Some(2.0), None))
        .field_with("PackCurrent", pace(10, Some(5.0), None))
        .field_with("InsideTemp", pace(10, Some(0.5), Some(120)))
        .field_with("OutsideTemp", pace(10, Some(0.5), Some(120)))
        // Installed firmware (`vehicle_state.car_version` on a poll). Re-sent
        // after a reconnect: an OTA often lands while the car is offline, and
        // fresh telemetry otherwise suppresses `vehicle_data`.
        .field_with("Version", pace(300, None, Some(900)));
    // Control states: no deadband, a short interval so a change from any app shows within
    // seconds, and a resend so a lost frame is corrected within 15 minutes.
    let config = CONTROL_FIELDS
        .iter()
        .fold(config, |config, name| {
            config.field_with(name, pace(1, None, Some(900)))
        })
        .build()
        .map_err(|err| AppError::message(err.to_string()))?;
    let value = config
        .to_value()
        .map_err(|err| AppError::message(err.to_string()))?;
    let parsed: tesla_fleet_api::TelemetryConfig = serde_json::from_value(value)
        .map_err(|_| AppError::message("telemetry config could not be encoded"))?;
    Ok(tesla_fleet_api::FleetTelemetryConfigRequest {
        vins: vins.to_vec(),
        config: parsed,
    })
}

fn pace(
    interval_seconds: u32,
    minimum_delta: Option<f64>,
    resend: Option<u32>,
) -> tesla_fleet_telemetry::FieldConfig {
    tesla_fleet_telemetry::FieldConfig {
        interval_seconds,
        minimum_delta,
        resend_interval_seconds: resend,
        include_fields: Vec::new(),
    }
}

pub(crate) async fn run(
    config: &Config,
    archive: Arc<Archive>,
    debug: DebugBoard,
    mut shutdown: watch::Receiver<bool>,
) {
    if !config.telemetry_enabled {
        debug.set_telemetry("disabled", None);
        return;
    }
    let (Some(cert_path), Some(key_path)) = (
        config.telemetry_cert_path.as_ref(),
        config.telemetry_key_path.as_ref(),
    ) else {
        tracing::error!(
            "telemetry is enabled but TELEMETRY_CERT_PATH or TELEMETRY_KEY_PATH is missing"
        );
        debug.set_telemetry(
            "error",
            Some("telemetry certificate or key path is missing".to_owned()),
        );
        return;
    };
    let certificate_pem = match std::fs::read_to_string(cert_path) {
        Ok(pem) => pem,
        Err(err) => {
            tracing::error!(error = %err, "could not read the telemetry certificate");
            debug.set_telemetry(
                "error",
                Some("telemetry certificate could not be read".to_owned()),
            );
            return;
        }
    };
    let private_key_pem = match std::fs::read_to_string(key_path) {
        Ok(pem) => pem,
        Err(err) => {
            tracing::error!(error = %err, "could not read the telemetry private key");
            debug.set_telemetry(
                "error",
                Some("telemetry private key could not be read".to_owned()),
            );
            return;
        }
    };
    let server_config = listener_config(config, certificate_pem, private_key_pem);
    let mut server = match TelemetryServer::bind(server_config).await {
        Ok(server) => server,
        Err(err) => {
            tracing::error!(error = %err, "telemetry listener failed");
            debug.set_telemetry("error", Some("telemetry listener failed".to_owned()));
            if let Ok(mut fault) = archive.listener_fault.lock() {
                *fault = Some("listen failed".to_owned());
            }
            return;
        }
    };
    if let Ok(mut fault) = archive.listener_fault.lock() {
        *fault = None;
    }
    tracing::info!(addr = %server.local_addr(), "fleet telemetry listening");
    debug.set_telemetry("listening", None);
    let mut folded: HashMap<String, Folded> = HashMap::new();
    loop {
        tokio::select! {
            _ = shutdown.changed() => {
                if *shutdown.borrow() {
                    break;
                }
            }
            record = server.incoming().recv() => {
                let Some(record) = record else { break };
                let mut batch = vec![record];
                while let Ok(next) = server.incoming().try_recv() {
                    batch.push(next);
                }
                batch.sort_by_key(|record| record.created_at);
                for record in batch {
                    if let Err(err) = handle_record(&archive, &mut folded, record).await {
                        tracing::warn!(error = %err, "telemetry record was not archived");
                    }
                }
            }
        }
    }
}

struct Folded {
    obs: Observation,
    connection_id: String,
}

async fn handle_record(
    archive: &Archive,
    folded: &mut HashMap<String, Folded>,
    record: IncomingRecord,
) -> Result<(), AppError> {
    match record.decoded {
        Decoded::VehicleData(data) => {
            let vin = data.vin().to_owned();
            if vin.is_empty() {
                return Ok(());
            }
            let slot = folded.entry(vin.clone()).or_insert_with(|| Folded {
                obs: Observation::at(Utc::now(), Presence::Online),
                connection_id: record.connection_id.clone(),
            });
            if slot.connection_id.is_empty() {
                slot.connection_id.clone_from(&record.connection_id);
            }
            let fresh_location = carries_location(&data);
            fold_vehicle_data(&mut slot.obs, &data);
            let snapshot = slot.obs.clone();
            crate::ingest::apply_telemetry_for_vin(
                archive,
                &vin,
                VehicleIdentity {
                    vin: &vin,
                    tesla_id: None,
                    legacy_vehicle_id: None,
                    name: None,
                },
                snapshot,
                fresh_location,
            )
            .await
        }
        Decoded::Connectivity(event) => {
            let vin = event.vin().to_owned();
            if vin.is_empty() {
                return Ok(());
            }
            let presence = match event.status() {
                TypedEnum::Known(ConnectivityEvent::Disconnected) => Presence::Offline,
                TypedEnum::Known(ConnectivityEvent::Connected) => Presence::Online,
                _ => return Ok(()),
            };
            if presence == Presence::Online {
                let connection_id = event.connection_id().to_owned();
                match folded.get_mut(&vin) {
                    Some(slot) => slot.connection_id.clone_from(&connection_id),
                    None => {
                        folded.insert(
                            vin,
                            Folded {
                                obs: Observation::at(Utc::now(), Presence::Online),
                                connection_id,
                            },
                        );
                    }
                }
                return Ok(());
            }
            let active = folded.get(&vin).map(|slot| slot.connection_id.as_str());
            if !crate::telemetry_health::disconnect_is_current(active, event.connection_id()) {
                return Ok(());
            }
            folded.remove(&vin);
            let slot = archive.runtimes.lock().await.get(&vin).cloned();
            if let Some(slot) = slot {
                slot.lock().await.last_telemetry = None;
            }
            apply_for_vin(
                archive,
                &vin,
                VehicleIdentity {
                    vin: &vin,
                    tesla_id: None,
                    legacy_vehicle_id: None,
                    name: None,
                },
                resting_observation(Utc::now(), presence),
                false,
                false,
            )
            .await
        }
        Decoded::Alerts(alerts) => {
            let count = alerts.alerts().len();
            tracing::info!(count, "telemetry alerts");
            for alert in alerts.alerts() {
                tracing::info!(alert = %clip_label(&alert.name), "telemetry alert");
            }
            Ok(())
        }
        Decoded::Errors(errors) => {
            tracing::warn!(count = errors.errors().len(), "telemetry vehicle errors");
            for error in errors.errors() {
                tracing::warn!(name = %clip_label(&error.name), "telemetry vehicle error");
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn clip_label(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars().take(64) {
        if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.') {
            out.push(ch);
        }
    }
    if out.is_empty() {
        "unknown".to_owned()
    } else {
        out
    }
}

/// The payload itself carries a `Location`. The folded observation keeps the
/// last one, which is stale on a speed- or gear-only message.
fn carries_location(data: &VehicleData) -> bool {
    data.iter().any(|datum| {
        datum.field == FieldKey::Known(Field::Location)
            && matches!(datum.value, DatumValue::Location(_))
    })
}

pub(crate) fn fold_vehicle_data(obs: &mut Observation, data: &VehicleData) {
    obs.presence = Presence::Online;
    if let Some(time) = data.created_at().and_then(|stamp| stamp.to_system_time()) {
        obs.at = DateTime::<Utc>::from(time);
    }
    let mut metric = crate::units::units_are_metric(obs.distance_unit.as_deref());
    let datums: Vec<DecodedDatum> = data.iter().collect();
    for datum in &datums {
        if let DatumValue::DistanceUnit(TypedEnum::Known(unit)) = &datum.value {
            metric = matches!(unit, DistanceUnit::Kilometers);
            obs.distance_unit = Some(if metric { "km/hr" } else { "mi/hr" }.to_owned());
        }
    }
    fold_datums(obs, &datums, metric);
}

/// Applies one telemetry payload. `DetailedChargeState` replaces the deprecated
/// `ChargeState` when both are present, whichever order the car sent them.
///
/// Temperatures are not held: a payload without them leaves them empty, and
/// [`crate::temps::RecentTemps`] decides for how long a reading still counts.
fn fold_datums(obs: &mut Observation, data: &[DecodedDatum], metric: bool) {
    obs.inside_temp_c = None;
    obs.outside_temp_c = None;
    for datum in data {
        apply_field(obs, datum.field, &datum.value, metric);
    }
    if let Some(state) = data.iter().find_map(|datum| {
        (datum.field == FieldKey::Known(Field::DetailedChargeState))
            .then(|| charge_label(&datum.value))
            .flatten()
    }) {
        obs.charging_state = Some(state.to_owned());
        obs.seen.charging_state = Some(obs.at);
    }
    // AC and DC power can arrive together; the charger power is the larger of
    // the two in this payload, not the largest value ever folded.
    let ac = payload_power(data, Field::AcChargingPower);
    let dc = payload_power(data, Field::DcChargingPower);
    let power = match (ac, dc) {
        (Some(ac), Some(dc)) => Some(ac.max(dc)),
        (ac, dc) => ac.or(dc),
    };
    // Power through the on-board charger is AC; DC power is a fast charger.
    if dc.is_some_and(|kw| kw > 0.0) {
        obs.fast_charger = Some(true);
    } else if ac.is_some_and(|kw| kw > 0.0) {
        obs.fast_charger = Some(false);
    }
    if let Some(power) = power {
        obs.charger_power_kw = Some(power);
    } else if !charging_label(obs.charging_state.as_deref()) {
        // Power is published on change only. Once the car reports it is no
        // longer charging, a held value would be stale.
        if obs.charger_power_kw.is_some() {
            obs.charger_power_kw = Some(0.0);
        }
    }
    if data
        .iter()
        .any(|datum| datum.field == FieldKey::Known(Field::PackCurrent))
    {
        obs.power_kw = pack_power_kw(obs.pack_voltage, payload_power(data, Field::PackCurrent));
    }
    if obs.charging_state.as_deref() == Some("Disconnected") {
        // The session counter belongs to the plug-in that just ended.
        obs.charge_energy_added_kwh = None;
    }
    refresh_plugged_in(obs);
    let plug_reported = data.iter().any(|datum| {
        matches!(
            datum.field,
            FieldKey::Known(
                Field::ChargeState
                    | Field::DetailedChargeState
                    | Field::ChargePortLatch
                    | Field::ChargingCableType
                    | Field::ChargePortDoorOpen
            )
        )
    });
    if plug_reported && obs.plugged_in.is_some() {
        obs.seen.plugged_in = Some(obs.at);
    }
}

/// Pack power in kW: positive while discharging, negative on regeneration or charge.
///
/// The car reports `PackCurrent` negative while discharging; `power_kw` follows
/// the Teslamate convention (consumption > 0), hence the sign flip.
fn pack_power_kw(voltage: Option<f64>, current: Option<f64>) -> Option<f64> {
    let power = -(voltage? * current?) / 1_000.0;
    power.is_finite().then_some(power)
}

/// Largest finite value of one power field in this payload.
fn payload_power(data: &[DecodedDatum], field: Field) -> Option<f64> {
    data.iter()
        .filter(|datum| datum.field == FieldKey::Known(field))
        .filter_map(|datum| number(&datum.value))
        .reduce(f64::max)
}

fn charging_label(state: Option<&str>) -> bool {
    matches!(state, None | Some("Charging" | "Starting"))
}

fn apply_field(obs: &mut Observation, field: FieldKey, value: &DatumValue, metric: bool) {
    let FieldKey::Known(field) = field else {
        return;
    };
    let units = if metric { Some("km/hr") } else { None };
    match field {
        Field::Soc | Field::BatteryLevel => {
            if let Some(level) = number(value) {
                obs.battery_level = Some(level);
                obs.battery_at = Some(obs.at);
            }
        }
        Field::RatedRange => obs.rated_range_km = number(value).and_then(miles_to_km),
        Field::IdealBatteryRange => obs.ideal_range_km = number(value).and_then(miles_to_km),
        Field::EstBatteryRange => obs.est_range_km = number(value).and_then(miles_to_km),
        Field::Odometer => obs.odometer_km = number(value).and_then(miles_to_km),
        Field::VehicleSpeed => {
            obs.speed_kmh = number(value).and_then(|speed| speed_to_kmh(speed, units));
        }
        Field::GpsHeading => obs.heading_deg = number(value),
        Field::Location => {
            if let DatumValue::Location(location) = value {
                obs.latitude = Some(location.latitude);
                obs.longitude = Some(location.longitude);
            }
        }
        Field::Gear => obs.shift_state = shift_label(value).map(str::to_owned),
        Field::ChargeState | Field::DetailedChargeState => {
            let label = charge_label(value).map(str::to_owned);
            confirm(
                label,
                &mut obs.charging_state,
                &mut obs.seen.charging_state,
                obs.at,
            );
        }
        // AC energy is measured before the charger losses; only the battery-side
        // counter matches `charge_energy_added`.
        Field::DcChargingEnergyIn => {
            if let Some(energy) = nonneg(number(value)) {
                obs.charge_energy_added_kwh = Some(energy);
            }
        }
        Field::ChargeLimitSoc => {
            confirm(
                number(value),
                &mut obs.charge_limit_soc,
                &mut obs.seen.charge_limit_soc,
                obs.at,
            );
        }
        Field::ChargeAmps => obs.charger_current = number(value),
        Field::ChargerVoltage => obs.charger_voltage = number(value),
        Field::PackVoltage => obs.pack_voltage = number(value),
        Field::InsideTemp => obs.inside_temp_c = number(value),
        Field::OutsideTemp => obs.outside_temp_c = number(value),
        Field::Locked => confirm(
            boolean(value),
            &mut obs.locked,
            &mut obs.seen.locked,
            obs.at,
        ),
        Field::SentryMode => {
            confirm(
                sentry_active(value),
                &mut obs.sentry_mode,
                &mut obs.seen.sentry_mode,
                obs.at,
            );
        }
        Field::Version => obs.software_version = text(value),
        Field::CarType => obs.model = text(value),
        Field::Trim => obs.trim_badging = text(value),
        Field::ExteriorColor => obs.exterior_color = text(value),
        Field::FastChargerPresent => obs.fast_charger = boolean(value),
        Field::ChargeCurrentRequest => obs.charge_current_request = number(value),
        Field::ChargePortDoorOpen => confirm(
            boolean(value),
            &mut obs.charge_port_door_open,
            &mut obs.seen.charge_port_door_open,
            obs.at,
        ),
        Field::ChargePortLatch => {
            if let Some(label) = latch_label(value) {
                obs.charge_port_latch = Some(label);
            }
        }
        Field::ChargingCableType => {
            if let Some(label) = cable_label(value) {
                obs.conn_charge_cable = Some(label);
            }
        }
        Field::FastChargerType => {
            if let Some(label) = fast_charger_label(value) {
                obs.fast_charger_type = Some(label);
            }
        }
        Field::TimeToFullCharge => obs.time_to_full_charge_h = nonneg(number(value)),
        Field::ScheduledChargingStartTime => {
            if let Some(minutes) = scheduled_minutes(value) {
                obs.scheduled_charging_start_time = Some(minutes);
            }
        }
        Field::ScheduledDepartureTime => {
            if let Some(minutes) = scheduled_minutes(value) {
                obs.scheduled_departure_time = Some(minutes);
            }
        }
        Field::ScheduledChargingMode => {
            if let Some(mode) = charging_mode_label(value) {
                obs.scheduled_charging_mode = Some(mode);
            }
        }
        Field::TpmsPressureFl => obs.tpms_pressure_fl = nonneg(number(value)),
        Field::TpmsPressureFr => obs.tpms_pressure_fr = nonneg(number(value)),
        Field::TpmsPressureRl => obs.tpms_pressure_rl = nonneg(number(value)),
        Field::TpmsPressureRr => obs.tpms_pressure_rr = nonneg(number(value)),
        Field::DoorState => apply_doors(obs, value),
        Field::FdWindow => confirm(
            window_code(value),
            &mut obs.fd_window,
            &mut obs.seen.fd_window,
            obs.at,
        ),
        Field::FpWindow => confirm(
            window_code(value),
            &mut obs.fp_window,
            &mut obs.seen.fp_window,
            obs.at,
        ),
        Field::RdWindow => confirm(
            window_code(value),
            &mut obs.rd_window,
            &mut obs.seen.rd_window,
            obs.at,
        ),
        Field::RpWindow => confirm(
            window_code(value),
            &mut obs.rp_window,
            &mut obs.seen.rp_window,
            obs.at,
        ),
        Field::BatteryHeaterOn => confirm(
            boolean(value),
            &mut obs.battery_heater_on,
            &mut obs.seen.battery_heater_on,
            obs.at,
        ),
        Field::PreconditioningEnabled => confirm(
            boolean(value),
            &mut obs.is_preconditioning,
            &mut obs.seen.is_preconditioning,
            obs.at,
        ),
        Field::HvacPower => apply_hvac(obs, value),
        _ => {}
    }
}

/// Stores a decoded control value with the payload time; an undecodable one changes nothing.
fn confirm<T>(
    value: Option<T>,
    slot: &mut Option<T>,
    seen: &mut Option<DateTime<Utc>>,
    at: DateTime<Utc>,
) {
    if let Some(value) = value {
        *slot = Some(value);
        *seen = Some(at);
    }
}

/// `SentryMode` is an enum on current firmware (`Off`, `Idle`, `Armed`, …) and a boolean on
/// older payloads. Any state but `Off` means sentry is on.
fn sentry_active(value: &DatumValue) -> Option<bool> {
    match value {
        DatumValue::SentryModeState(TypedEnum::Known(state)) => match state {
            SentryModeState::Unknown => None,
            SentryModeState::Off => Some(false),
            _ => Some(true),
        },
        other => boolean(other),
    }
}

fn nonneg(value: Option<f64>) -> Option<f64> {
    value.filter(|number| number.is_finite() && *number >= 0.0)
}

fn apply_doors(obs: &mut Observation, value: &DatumValue) {
    let DatumValue::Doors(doors) = value else {
        return;
    };
    let at = obs.at;
    for (open, slot, seen) in [
        (doors.driver_front, &mut obs.df, &mut obs.seen.df),
        (doors.driver_rear, &mut obs.dr, &mut obs.seen.dr),
        (doors.passenger_front, &mut obs.pf, &mut obs.seen.pf),
        (doors.passenger_rear, &mut obs.pr, &mut obs.seen.pr),
        (doors.trunk_front, &mut obs.ft, &mut obs.seen.ft),
        (doors.trunk_rear, &mut obs.rt, &mut obs.seen.rt),
    ] {
        confirm(Some(i32::from(open)), slot, seen, at);
    }
}

fn window_code(value: &DatumValue) -> Option<i32> {
    match value {
        DatumValue::WindowState(TypedEnum::Known(state)) => match state {
            WindowState::Closed => Some(0),
            WindowState::PartiallyOpen => Some(1),
            WindowState::Opened => Some(2),
            WindowState::Unknown => None,
        },
        DatumValue::String(text) => match text.trim().to_ascii_lowercase().as_str() {
            "closed" | "close" | "windowstateclosed" => Some(0),
            "partiallyopen" | "partial" | "windowstatepartiallyopen" => Some(1),
            "opened" | "open" | "windowstateopened" => Some(2),
            _ => None,
        },
        _ => None,
    }
}

fn latch_label(value: &DatumValue) -> Option<String> {
    match value {
        DatumValue::ChargePortLatch(TypedEnum::Known(state)) => match state {
            ChargePortLatchValue::ChargePortLatchEngaged => Some("Engaged".to_owned()),
            ChargePortLatchValue::ChargePortLatchDisengaged => Some("Disengaged".to_owned()),
            ChargePortLatchValue::ChargePortLatchBlocking => Some("Blocking".to_owned()),
            _ => None,
        },
        DatumValue::String(text) => match text.trim().to_ascii_lowercase().as_str() {
            "engaged" => Some("Engaged".to_owned()),
            "disengaged" => Some("Disengaged".to_owned()),
            "blocking" => Some("Blocking".to_owned()),
            _ => None,
        },
        _ => None,
    }
}

fn cable_label(value: &DatumValue) -> Option<String> {
    match value {
        DatumValue::CableType(TypedEnum::Known(kind)) => match kind {
            CableType::Iec => Some("IEC".to_owned()),
            CableType::Sae => Some("SAE".to_owned()),
            CableType::GbAc => Some("GB_AC".to_owned()),
            CableType::GbDc => Some("GB_DC".to_owned()),
            _ => None,
        },
        DatumValue::String(text) if !text.trim().is_empty() => Some(text.trim().to_owned()),
        _ => None,
    }
}

fn fast_charger_label(value: &DatumValue) -> Option<String> {
    let raw = match value {
        DatumValue::FastCharger(TypedEnum::Known(kind)) => match kind {
            FastCharger::Supercharger => Some("Supercharger"),
            FastCharger::ChAdeMo => Some("CHAdeMO"),
            FastCharger::Gb => Some("GB"),
            FastCharger::AcSingleWireCan => Some("ACSingleWireCAN"),
            FastCharger::Combo => Some("Combo"),
            FastCharger::McSingleWireCan => Some("MCSingleWireCAN"),
            FastCharger::Other => Some("Other"),
            FastCharger::Unknown | FastCharger::Sna => None,
        },
        DatumValue::String(text) if !text.trim().is_empty() => Some(text.trim()),
        _ => None,
    }?;
    sanitize_charger_type(Some(raw))
}

fn scheduled_minutes(value: &DatumValue) -> Option<i32> {
    if let DatumValue::Time(time) = value {
        if (0..24).contains(&time.hour) && (0..60).contains(&time.minute) {
            return Some(time.hour * 60 + time.minute);
        }
        return None;
    }
    crate::units::minutes_after_midnight(number(value)?)
}

fn apply_hvac(obs: &mut Observation, value: &DatumValue) {
    let DatumValue::HvacPower(TypedEnum::Known(state)) = value else {
        return;
    };
    let at = obs.at;
    let (climate, preconditioning) = match state {
        // HVAC off also ends any preconditioning.
        HvacPowerState::Off => (Some(false), Some(false)),
        HvacPowerState::On | HvacPowerState::OverheatProtect => (Some(true), None),
        HvacPowerState::Precondition => (Some(true), Some(true)),
        HvacPowerState::Unknown => (None, None),
    };
    confirm(climate, &mut obs.climate_on, &mut obs.seen.climate_on, at);
    confirm(
        preconditioning,
        &mut obs.is_preconditioning,
        &mut obs.seen.is_preconditioning,
        at,
    );
}

fn number(value: &DatumValue) -> Option<f64> {
    match value {
        DatumValue::Double(number) => finite(*number),
        DatumValue::Float(number) => finite(f64::from(*number)),
        DatumValue::Int(number) => Some(f64::from(*number)),
        DatumValue::Long(number) => i32::try_from(*number).ok().map(f64::from),
        _ => None,
    }
}

fn finite(value: f64) -> Option<f64> {
    value.is_finite().then_some(value)
}

fn boolean(value: &DatumValue) -> Option<bool> {
    match value {
        DatumValue::Boolean(value) => Some(*value),
        _ => None,
    }
}

fn text(value: &DatumValue) -> Option<String> {
    match value {
        DatumValue::String(value) if !value.is_empty() => Some(value.clone()),
        _ => None,
    }
}

fn shift_label(value: &DatumValue) -> Option<&'static str> {
    let DatumValue::ShiftState(TypedEnum::Known(shift)) = value else {
        return None;
    };
    Some(match shift {
        ShiftState::D => "D",
        ShiftState::R => "R",
        ShiftState::N => "N",
        ShiftState::P => "P",
        _ => return None,
    })
}

fn charge_label(value: &DatumValue) -> Option<&'static str> {
    match value {
        DatumValue::ChargingState(TypedEnum::Known(state)) => match state {
            ChargingState::ChargeStateCharging => Some("Charging"),
            ChargingState::ChargeStateStarting => Some("Starting"),
            ChargingState::ChargeStateDisconnected => Some("Disconnected"),
            ChargingState::ChargeStateComplete => Some("Complete"),
            ChargingState::ChargeStateStopped => Some("Stopped"),
            ChargingState::ChargeStateNoPower => Some("NoPower"),
            ChargingState::ChargeStateUnknown => None,
        },
        DatumValue::DetailedChargeState(TypedEnum::Known(state)) => match state {
            DetailedChargeStateValue::DetailedChargeStateCharging => Some("Charging"),
            DetailedChargeStateValue::DetailedChargeStateStarting => Some("Starting"),
            DetailedChargeStateValue::DetailedChargeStateDisconnected => Some("Disconnected"),
            DetailedChargeStateValue::DetailedChargeStateComplete => Some("Complete"),
            DetailedChargeStateValue::DetailedChargeStateStopped => Some("Stopped"),
            DetailedChargeStateValue::DetailedChargeStateNoPower => Some("NoPower"),
            DetailedChargeStateValue::DetailedChargeStateUnknown => None,
        },
        _ => None,
    }
}

fn charging_mode_label(value: &DatumValue) -> Option<String> {
    let mode = match value {
        DatumValue::ScheduledChargingMode(TypedEnum::Known(mode)) => match mode {
            ScheduledChargingModeValue::ScheduledChargingModeOff => "Off",
            ScheduledChargingModeValue::ScheduledChargingModeStartAt => "StartAt",
            ScheduledChargingModeValue::ScheduledChargingModeDepartBy => "DepartBy",
            ScheduledChargingModeValue::ScheduledChargingModeUnknown => return None,
        },
        DatumValue::String(text) => {
            return crate::state::normalize_charging_mode(text).map(str::to_owned);
        }
        _ => return None,
    };
    Some(mode.to_owned())
}

/// Listener settings: Tesla's production client CAs and the configured limits.
fn listener_config(
    config: &Config,
    certificate_pem: String,
    private_key_pem: String,
) -> ServerConfig {
    let mut listener = ServerConfig::new(config.telemetry_bind, certificate_pem, private_key_pem);
    listener.client_ca = ClientCa::TeslaProd;
    listener.handshake_timeout = config.telemetry_handshake_timeout;
    listener.idle_timeout = config.telemetry_idle_timeout;
    listener.max_connections = config.telemetry_max_connections;
    listener
}

#[cfg(test)]
mod tests {
    use super::{fold_vehicle_data, subscription};

    #[test]
    fn the_listener_takes_its_limits_from_the_config() {
        let mut map = std::collections::BTreeMap::new();
        for (key, value) in [
            ("TESLA_CLIENT_ID", "id"),
            ("TESLA_CLIENT_SECRET", "secret"),
            (
                "TESLA_FLEET_AUDIENCE",
                "https://fleet-api.prd.eu.vn.cloud.tesla.com",
            ),
            ("TESLA_DOMAIN", "logger.example"),
            ("DATABASE_URL", "postgres://localhost/tesla"),
            ("TESLA_PRIVATE_KEY_PATH", "/keys/key.pem"),
            ("TESLA_TOKEN_STORE_PATH", "/data/tokens.json"),
            ("TAILSA_ADMIN_PASSWORD", "password-value"),
            ("TELEMETRY_HANDSHAKE_TIMEOUT_SECS", "7"),
            ("TELEMETRY_IDLE_TIMEOUT_SECS", "90"),
            ("TELEMETRY_MAX_CONNECTIONS", "12"),
        ] {
            map.insert(key.to_owned(), value.to_owned());
        }
        let config = crate::config::Config::from_map(&map).unwrap();
        let listener = super::listener_config(&config, String::new(), String::new());
        assert_eq!(listener.bind, config.telemetry_bind);
        assert_eq!(listener.handshake_timeout.as_secs(), 7);
        assert_eq!(listener.idle_timeout.as_secs(), 90);
        assert_eq!(listener.max_connections, 12);
    }

    #[test]
    fn telemetry_subscription_includes_charge_gear_and_location_deltas() {
        let request = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        let fields = &request.config.fields;
        assert!(fields.contains_key("DetailedChargeState"));
        assert!(fields.contains_key("ChargeState"));
        assert!(fields.contains_key("Gear"));
        assert!(fields.contains_key("ScheduledChargingMode"));
        assert!(fields.contains_key("ScheduledDepartureTime"));
        // About one fix every 3 s while driving; nothing from a parked car.
        assert_eq!(fields["Location"].interval_seconds, 3);
        assert_eq!(fields["Location"].minimum_delta, Some(5.0));
        assert_eq!(fields["Soc"].minimum_delta, Some(0.1));
        // Re-sent so a reconnect or a logger restart gets them back without a change.
        assert_eq!(fields["Odometer"].resend_interval_seconds, Some(300));
        assert_eq!(fields["Soc"].resend_interval_seconds, Some(300));
        // A reconnect or restart learns the gear again well within the drive grace.
        assert!(
            fields["Gear"]
                .resend_interval_seconds
                .is_some_and(|secs| secs <= 60)
        );
        // Drive power is pack voltage times pack current.
        assert!(fields.contains_key("PackVoltage"));
        assert!(fields.contains_key("PackCurrent"));
        // Version is the installed firmware, not SoftwareUpdateVersion (the
        // pending update). It is re-sent so a reconnect after an OTA still
        // fills software_version: vehicle_data is skipped while telemetry is fresh.
        assert!(
            fields.contains_key("Version"),
            "the subscription must ask for the installed software version"
        );
        assert!(
            fields["Version"].resend_interval_seconds.is_some(),
            "Version must be re-sent after a reconnect"
        );
        assert!(!fields.contains_key("SoftwareUpdateVersion"));
        assert!(fields.contains_key("FastChargerType"));
        assert_eq!(fields["FastChargerType"].interval_seconds, 10);
        assert_eq!(fields["FastChargerType"].minimum_delta, None);
        assert_eq!(fields["FastChargerType"].resend_interval_seconds, Some(900));
        // Drive energy is the rated range used times the car's efficiency; the
        // value parked before a drive must already be known when it starts.
        assert!(fields["RatedRange"].resend_interval_seconds.is_some());
        assert!(
            fields["IdealBatteryRange"]
                .resend_interval_seconds
                .is_some()
        );
        // Cabin and outside temperatures for the drive points: on a 0.5 °C change,
        // and re-sent every two minutes so a held reading stays under
        // `temps::MAX_AGE`.
        for name in ["InsideTemp", "OutsideTemp"] {
            assert_eq!(fields[name].interval_seconds, 10, "{name}");
            assert_eq!(fields[name].minimum_delta, Some(0.5), "{name}");
            let resend = fields[name].resend_interval_seconds.unwrap_or(u32::MAX);
            assert!(
                i64::from(resend) < crate::temps::MAX_AGE.num_seconds(),
                "{name}"
            );
        }
        assert!(fields.values().all(|field| field.interval_seconds > 0));
        assert_eq!(request.config.hostname, "logger.example");
        assert!(request.config.ca.contains("MIIB"));
        let chained = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nLEAFDATA\n-----END CERTIFICATE-----\n\
             -----BEGIN CERTIFICATE-----\nROOTDATA\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        assert!(chained.config.ca.contains("ROOTDATA"));
        assert!(!chained.config.ca.contains("LEAFDATA"));
    }

    use crate::state::{Observation, Presence};
    use chrono::Utc;
    use tesla_fleet_telemetry::DecodeOptions;

    #[test]
    fn telemetry_version_is_the_installed_firmware_not_a_pending_update() {
        use super::{DecodedDatum, fold_datums};
        use tesla_fleet_telemetry::proto::vehicle_data::Field;
        use tesla_fleet_telemetry::{DatumValue, FieldKey};

        let datum = |field: Field, text: &str| DecodedDatum {
            field: FieldKey::Known(field),
            value: DatumValue::String(text.to_owned()),
        };
        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &[datum(Field::Version, "2026.38.6 1a2b3c4d")],
            true,
        );
        assert_eq!(obs.software_version.as_deref(), Some("2026.38.6 1a2b3c4d"));
        fold_datums(
            &mut obs,
            &[datum(Field::SoftwareUpdateVersion, "2026.44.3.2")],
            true,
        );
        assert_eq!(
            obs.software_version.as_deref(),
            Some("2026.38.6 1a2b3c4d"),
            "a pending update must not replace the installed version"
        );
        fold_datums(&mut obs, &[datum(Field::Version, "2026.44.3.2")], true);
        assert_eq!(obs.software_version.as_deref(), Some("2026.44.3.2"));
    }

    #[test]
    fn folds_a_reference_vehicle_payload() {
        let bytes =
            include_bytes!("../../crates/tesla-fleet-telemetry/tests/fixtures/vehicle_data.pb");
        let data = tesla_fleet_telemetry::decode_vehicle_data(
            bytes,
            &DecodeOptions {
                vin_override: Some("5YJ3E1EA7KF000001".to_owned()),
                device_client_version: None,
            },
        )
        .unwrap();
        let mut obs = Observation::at(Utc::now(), Presence::Offline);
        fold_vehicle_data(&mut obs, &data);
        assert_eq!(obs.presence, Presence::Online);
        assert_eq!(obs.battery_level, Some(81.5));
        let latitude = obs.latitude.unwrap();
        assert!((latitude - 37.412_374).abs() < 1e-6);
        assert!(obs.shift_state.is_some());
    }

    #[test]
    fn keeps_fields_that_a_later_sparse_payload_omits() {
        let bytes =
            include_bytes!("../../crates/tesla-fleet-telemetry/tests/fixtures/vehicle_data.pb");
        let data =
            tesla_fleet_telemetry::decode_vehicle_data(bytes, &DecodeOptions::default()).unwrap();
        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_vehicle_data(&mut obs, &data);
        let shift = obs.shift_state.clone();
        obs.battery_level = Some(10.0);
        fold_vehicle_data(&mut obs, &data);
        assert_eq!(obs.shift_state, shift);
        assert_eq!(obs.battery_level, Some(81.5));
    }

    #[test]
    fn folds_charge_closures_and_tire_pressure() {
        use super::{apply_field, refresh_plugged_in};
        use tesla_fleet_telemetry::proto::vehicle_data::{
            ChargePortLatchValue, Doors, Field, HvacPowerState, WindowState,
        };
        use tesla_fleet_telemetry::{DatumValue, FieldKey, TypedEnum};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        let known = FieldKey::Known;
        apply_field(
            &mut obs,
            known(Field::TpmsPressureFl),
            &DatumValue::Double(2.9),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::DoorState),
            &DatumValue::Doors(Doors {
                driver_front: true,
                trunk_rear: true,
                ..Doors::default()
            }),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::FdWindow),
            &DatumValue::WindowState(TypedEnum::Known(WindowState::Closed)),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::ChargerVoltage),
            &DatumValue::Double(240.0),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::ChargePortLatch),
            &DatumValue::ChargePortLatch(TypedEnum::Known(
                ChargePortLatchValue::ChargePortLatchEngaged,
            )),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::TimeToFullCharge),
            &DatumValue::Double(1.25),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::BatteryHeaterOn),
            &DatumValue::Boolean(true),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::HvacPower),
            &DatumValue::HvacPower(TypedEnum::Known(HvacPowerState::Precondition)),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::ScheduledChargingStartTime),
            &DatumValue::Int(1320),
            true,
        );
        refresh_plugged_in(&mut obs);
        assert_eq!(obs.tpms_pressure_fl, Some(2.9));
        assert_eq!(obs.df, Some(1));
        assert_eq!(obs.dr, Some(0));
        assert_eq!(obs.rt, Some(1));
        assert_eq!(obs.fd_window, Some(0));
        assert_eq!(obs.charger_voltage, Some(240.0));
        assert_eq!(obs.charge_port_latch.as_deref(), Some("Engaged"));
        assert_eq!(obs.plugged_in, Some(true));
        assert_eq!(obs.time_to_full_charge_h, Some(1.25));
        assert_eq!(obs.battery_heater_on, Some(true));
        assert_eq!(obs.climate_on, Some(true));
        assert_eq!(obs.is_preconditioning, Some(true));
        assert_eq!(obs.scheduled_charging_start_time, Some(1320));
    }

    #[test]
    fn detailed_charge_state_marks_a_stopped_cable_as_plugged() {
        use super::{apply_field, refresh_plugged_in};
        use tesla_fleet_telemetry::proto::vehicle_data::{DetailedChargeStateValue, Field};
        use tesla_fleet_telemetry::{DatumValue, FieldKey, TypedEnum};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        apply_field(
            &mut obs,
            FieldKey::Known(Field::DetailedChargeState),
            &DatumValue::DetailedChargeState(TypedEnum::Known(
                DetailedChargeStateValue::DetailedChargeStateStopped,
            )),
            true,
        );
        obs.charge_port_latch = Some("Engaged".to_owned());
        obs.charge_port_door_open = Some(false);
        obs.charger_power_kw = Some(0.0);
        refresh_plugged_in(&mut obs);
        assert_eq!(obs.charging_state.as_deref(), Some("Stopped"));
        assert_eq!(obs.plugged_in, Some(true));
    }

    fn charge_payload(
        state: tesla_fleet_telemetry::proto::vehicle_data::DetailedChargeStateValue,
        values: &[(tesla_fleet_telemetry::proto::vehicle_data::Field, f64)],
    ) -> Vec<super::DecodedDatum> {
        use tesla_fleet_telemetry::proto::vehicle_data::Field;
        use tesla_fleet_telemetry::{DatumValue, FieldKey, TypedEnum};
        let mut data = vec![super::DecodedDatum {
            field: FieldKey::Known(Field::DetailedChargeState),
            value: DatumValue::DetailedChargeState(TypedEnum::Known(state)),
        }];
        data.extend(values.iter().map(|(field, value)| super::DecodedDatum {
            field: FieldKey::Known(*field),
            value: DatumValue::Double(*value),
        }));
        data
    }

    #[test]
    fn charger_power_follows_the_latest_payload_instead_of_the_highest_ever() {
        use super::fold_datums;
        use tesla_fleet_telemetry::proto::vehicle_data::{DetailedChargeStateValue, Field};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateCharging,
                &[(Field::AcChargingPower, 7.2), (Field::DcChargingPower, 0.0)],
            ),
            true,
        );
        assert_eq!(obs.charger_power_kw, Some(7.2));
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateComplete,
                &[(Field::AcChargingPower, 0.0)],
            ),
            true,
        );
        assert_eq!(
            obs.charger_power_kw,
            Some(0.0),
            "power drops when charging stops"
        );
    }

    #[test]
    fn a_temperature_belongs_to_the_payload_that_carries_it() {
        use super::{DecodedDatum, fold_datums};
        use tesla_fleet_telemetry::proto::vehicle_data::Field;
        use tesla_fleet_telemetry::{DatumValue, FieldKey};

        let payload = |values: &[(Field, f64)]| -> Vec<DecodedDatum> {
            values
                .iter()
                .map(|(field, value)| DecodedDatum {
                    field: FieldKey::Known(*field),
                    value: DatumValue::Double(*value),
                })
                .collect()
        };
        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &payload(&[(Field::InsideTemp, 19.5), (Field::OutsideTemp, 8.0)]),
            true,
        );
        assert_eq!(obs.inside_temp_c, Some(19.5));
        assert_eq!(obs.outside_temp_c, Some(8.0));
        // The fold holds other fields, but not a temperature: its age is the
        // logger's to judge (`temps::RecentTemps`), not the fold's.
        fold_datums(&mut obs, &payload(&[(Field::Soc, 60.0)]), true);
        assert_eq!(obs.inside_temp_c, None);
        assert_eq!(obs.outside_temp_c, None);
        assert_eq!(obs.battery_level, Some(60.0));
    }

    #[test]
    fn a_battery_reading_keeps_the_time_the_car_measured_it() {
        use super::{DecodedDatum, fold_datums};
        use tesla_fleet_telemetry::proto::vehicle_data::Field;
        use tesla_fleet_telemetry::{DatumValue, FieldKey};

        let soc = |level: f64| {
            vec![DecodedDatum {
                field: FieldKey::Known(Field::Soc),
                value: DatumValue::Double(level),
            }]
        };
        let sparse = vec![DecodedDatum {
            field: FieldKey::Known(Field::VehicleSpeed),
            value: DatumValue::Double(0.0),
        }];
        let first = Utc::now();
        let mut obs = Observation::at(first, Presence::Online);
        fold_datums(&mut obs, &soc(60.0), true);
        assert_eq!(obs.battery_at, Some(first));
        // A later payload that carries no level is not a later reading of the level.
        obs.at = first + chrono::Duration::seconds(30);
        fold_datums(&mut obs, &sparse, true);
        assert_eq!(obs.battery_level, Some(60.0));
        assert_eq!(obs.battery_at, Some(first));
        fold_datums(&mut obs, &soc(59.0), true);
        assert_eq!(obs.battery_at, Some(first + chrono::Duration::seconds(30)));
    }

    #[test]
    fn pack_voltage_and_current_give_the_drive_power() {
        use super::{DecodedDatum, fold_datums};
        use tesla_fleet_telemetry::proto::vehicle_data::Field;
        use tesla_fleet_telemetry::{DatumValue, FieldKey};

        let payload = |values: &[(Field, f64)]| -> Vec<DecodedDatum> {
            values
                .iter()
                .map(|(field, value)| DecodedDatum {
                    field: FieldKey::Known(*field),
                    value: DatumValue::Double(*value),
                })
                .collect()
        };
        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &payload(&[(Field::PackVoltage, 400.0), (Field::PackCurrent, -50.0)]),
            true,
        );
        // The car reports a negative PackCurrent while discharging; power_kw
        // follows the Teslamate convention: consumption > 0, regeneration < 0.
        assert_eq!(obs.power_kw, Some(20.0), "discharging: positive kW");
        assert_eq!(
            obs.charger_voltage, None,
            "pack voltage is not the charger voltage"
        );
        // Current changes far more often than voltage: the held voltage is reused.
        fold_datums(&mut obs, &payload(&[(Field::PackCurrent, 25.0)]), true);
        assert_eq!(obs.power_kw, Some(-10.0), "regeneration: negative kW");
        // A payload without pack data keeps the last power.
        fold_datums(&mut obs, &payload(&[(Field::Soc, 60.0)]), true);
        assert_eq!(obs.power_kw, Some(-10.0));
    }

    #[test]
    fn charger_power_tells_ac_from_dc() {
        use super::fold_datums;
        use tesla_fleet_telemetry::proto::vehicle_data::{DetailedChargeStateValue, Field};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateCharging,
                &[(Field::AcChargingPower, 7.0)],
            ),
            true,
        );
        assert_eq!(obs.fast_charger, Some(false), "on-board charger");
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateCharging,
                &[
                    (Field::AcChargingPower, 0.0),
                    (Field::DcChargingPower, 95.0),
                ],
            ),
            true,
        );
        assert_eq!(obs.fast_charger, Some(true), "fast charger");
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateCharging,
                &[
                    (Field::AcChargingPower, 11.0),
                    (Field::DcChargingPower, 0.0),
                ],
            ),
            true,
        );
        assert_eq!(obs.fast_charger, Some(false), "back on AC");
    }

    #[test]
    fn fast_charger_type_maps_supercharger_and_drops_sna() {
        use super::{DecodedDatum, fold_datums};
        use tesla_fleet_telemetry::proto::vehicle_data::{FastCharger, Field};
        use tesla_fleet_telemetry::{DatumValue, FieldKey, TypedEnum};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &[DecodedDatum {
                field: FieldKey::Known(Field::FastChargerType),
                value: DatumValue::FastCharger(TypedEnum::Known(FastCharger::Supercharger)),
            }],
            true,
        );
        assert_eq!(obs.fast_charger_type.as_deref(), Some("Supercharger"));

        fold_datums(
            &mut obs,
            &[DecodedDatum {
                field: FieldKey::Known(Field::FastChargerType),
                value: DatumValue::FastCharger(TypedEnum::Known(FastCharger::Combo)),
            }],
            true,
        );
        assert_eq!(obs.fast_charger_type.as_deref(), Some("Combo"));

        fold_datums(
            &mut obs,
            &[DecodedDatum {
                field: FieldKey::Known(Field::FastChargerType),
                value: DatumValue::FastCharger(TypedEnum::Known(FastCharger::Sna)),
            }],
            true,
        );
        // SNA means "signal not available"; keep the last real type rather than
        // clearing it with a placeholder.
        assert_eq!(obs.fast_charger_type.as_deref(), Some("Combo"));
    }

    #[test]
    fn fast_charger_label_covers_known_types() {
        use super::fast_charger_label;
        use tesla_fleet_telemetry::proto::vehicle_data::FastCharger;
        use tesla_fleet_telemetry::{DatumValue, TypedEnum};

        let cases = [
            (FastCharger::Supercharger, Some("Supercharger")),
            (FastCharger::ChAdeMo, Some("CHAdeMO")),
            (FastCharger::Gb, Some("GB")),
            (FastCharger::AcSingleWireCan, Some("ACSingleWireCAN")),
            (FastCharger::Combo, Some("Combo")),
            (FastCharger::McSingleWireCan, Some("MCSingleWireCAN")),
            (FastCharger::Other, Some("Other")),
            (FastCharger::Unknown, None),
            (FastCharger::Sna, None),
        ];
        for (kind, expected) in cases {
            let value = DatumValue::FastCharger(TypedEnum::Known(kind));
            assert_eq!(fast_charger_label(&value).as_deref(), expected, "{kind:?}");
        }
        assert_eq!(
            fast_charger_label(&DatumValue::String("  Supercharger  ".into())).as_deref(),
            Some("Supercharger")
        );
        assert_eq!(
            fast_charger_label(&DatumValue::String("<invalid>".into())),
            None
        );
    }

    #[test]
    fn charge_energy_comes_from_the_battery_side_counter() {
        use super::fold_datums;
        use tesla_fleet_telemetry::proto::vehicle_data::{DetailedChargeStateValue, Field};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateCharging,
                &[
                    (Field::AcChargingEnergyIn, 17.4),
                    (Field::DcChargingEnergyIn, 16.1),
                ],
            ),
            true,
        );
        // DCChargingEnergyIn is the vehicle_data charge_energy_added equivalent.
        assert_eq!(obs.charge_energy_added_kwh, Some(16.1));
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateDisconnected,
                &[],
            ),
            true,
        );
        assert_eq!(
            obs.charge_energy_added_kwh, None,
            "an unplugged cable ends the session counter"
        );
        fold_datums(
            &mut obs,
            &charge_payload(
                DetailedChargeStateValue::DetailedChargeStateCharging,
                &[(Field::DcChargingEnergyIn, 0.4)],
            ),
            true,
        );
        assert_eq!(obs.charge_energy_added_kwh, Some(0.4));
    }

    #[test]
    fn the_speed_is_streamed_down_to_a_tenth_of_a_mile_per_hour() {
        // With a 1 mph deadband the drop to 0 at a stop could be skipped and the last small
        // sample stayed on screen (1 km/h). 0.1 mph is about 0.16 km/h, which prints as 0.
        let request = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        let fields = &request.config.fields;
        assert_eq!(fields["VehicleSpeed"].minimum_delta, Some(0.1));
        assert_eq!(fields["VehicleSpeed"].interval_seconds, 1);
    }

    #[test]
    fn subscription_streams_the_charge_energy_counter() {
        let request = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        let fields = &request.config.fields;
        let energy = &fields["DCChargingEnergyIn"];
        assert_eq!(energy.minimum_delta, Some(0.1));
        assert_eq!(energy.resend_interval_seconds, Some(300));
    }

    #[test]
    fn detailed_charge_state_wins_when_the_deprecated_field_says_disconnected() {
        use super::{DecodedDatum, fold_datums};
        use tesla_fleet_telemetry::proto::vehicle_data::{
            ChargingState, DetailedChargeStateValue, Field,
        };
        use tesla_fleet_telemetry::{DatumValue, FieldKey, TypedEnum};

        let known = FieldKey::Known;
        let datums = [
            DecodedDatum {
                field: known(Field::DetailedChargeState),
                value: DatumValue::DetailedChargeState(TypedEnum::Known(
                    DetailedChargeStateValue::DetailedChargeStateStopped,
                )),
            },
            DecodedDatum {
                field: known(Field::ChargeState),
                value: DatumValue::ChargingState(TypedEnum::Known(
                    ChargingState::ChargeStateDisconnected,
                )),
            },
        ];
        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(&mut obs, &datums, true);
        assert_eq!(obs.charging_state.as_deref(), Some("Stopped"));
        assert_eq!(obs.plugged_in, Some(true));
    }

    #[test]
    fn folds_a_departure_schedule_in_local_minutes() {
        use super::apply_field;
        use tesla_fleet_telemetry::proto::vehicle_data::{Field, ScheduledChargingModeValue, Time};
        use tesla_fleet_telemetry::{DatumValue, FieldKey, TypedEnum};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        let known = FieldKey::Known;
        apply_field(
            &mut obs,
            known(Field::ScheduledChargingMode),
            &DatumValue::ScheduledChargingMode(TypedEnum::Known(
                ScheduledChargingModeValue::ScheduledChargingModeDepartBy,
            )),
            true,
        );
        apply_field(
            &mut obs,
            known(Field::ScheduledDepartureTime),
            &DatumValue::Time(Time {
                hour: 7,
                minute: 30,
                second: 0,
            }),
            true,
        );
        assert_eq!(obs.scheduled_charging_mode.as_deref(), Some("DepartBy"));
        assert_eq!(obs.scheduled_departure_time, Some(7 * 60 + 30));
    }
}

/// Replays Fleet Telemetry records through [`handle_record`] the way the receiver
/// loop does: sparse payloads that only carry fields whose value changed.
#[cfg(test)]
mod replay_tests {
    use std::collections::HashMap;

    use chrono::{DateTime, Duration, Utc};
    use prost::Message;
    use tesla_fleet_telemetry::proto::vehicle_connectivity::{
        ConnectivityEvent, VehicleConnectivity,
    };
    use tesla_fleet_telemetry::proto::vehicle_data::{
        Datum, Field, LocationValue, Payload, ShiftState, Value, value::Value as Raw,
    };
    use tesla_fleet_telemetry::{DecodeOptions, Decoded, IncomingRecord};

    use super::{Folded, handle_record};
    use crate::ingest::Archive;
    use crate::persist::VehicleIdentity;
    use crate::test_util::TestDb;

    const VIN: &str = "TEST00000000VIN02";
    const SOCKET: &str = "test-socket-1";

    enum Signal {
        Gear(ShiftState),
        Speed(f64),
        Location(f64, f64),
        OdometerMiles(f64),
        Soc(f64),
    }

    fn archive(pool: sqlx::PgPool) -> Archive {
        let (events, _) = tokio::sync::broadcast::channel(64);
        Archive::new(
            pool,
            crate::geocode::Geocoder::disabled(),
            events,
            crate::drive_gps::GpsBoard::default(),
        )
    }

    fn identity() -> VehicleIdentity<'static> {
        VehicleIdentity {
            vin: VIN,
            tesla_id: Some(31),
            legacy_vehicle_id: Some(41),
            name: Some("Replay"),
        }
    }

    fn stamp(at: DateTime<Utc>) -> prost_types::Timestamp {
        prost_types::Timestamp {
            seconds: at.timestamp(),
            nanos: i32::try_from(at.timestamp_subsec_nanos()).unwrap(),
        }
    }

    fn options() -> DecodeOptions {
        DecodeOptions {
            vin_override: Some(VIN.to_owned()),
            device_client_version: None,
        }
    }

    fn record(
        at: DateTime<Utc>,
        topic: &str,
        payload: Vec<u8>,
        decoded: Decoded,
    ) -> IncomingRecord {
        IncomingRecord {
            topic: topic.to_owned(),
            txid: Vec::new(),
            message_id: Vec::new(),
            sender_id: String::new(),
            device_type: String::new(),
            device_id: VIN.to_owned(),
            cert_device_type: String::new(),
            cert_device_id: VIN.to_owned(),
            created_at: u32::try_from(at.timestamp()).unwrap(),
            delivered_at_epoch_ms: 0,
            received_at_epoch_ms: 0,
            device_client_version: String::new(),
            network_interface: String::new(),
            connection_id: SOCKET.to_owned(),
            payload,
            decoded,
        }
    }

    fn vehicle_data(at: DateTime<Utc>, signals: &[Signal]) -> IncomingRecord {
        let data = signals
            .iter()
            .map(|signal| {
                let (key, value) = match signal {
                    Signal::Gear(shift) => (Field::Gear, Raw::ShiftStateValue(*shift as i32)),
                    Signal::Speed(kmh) => (Field::VehicleSpeed, Raw::DoubleValue(*kmh)),
                    Signal::Location(latitude, longitude) => (
                        Field::Location,
                        Raw::LocationValue(LocationValue {
                            latitude: *latitude,
                            longitude: *longitude,
                        }),
                    ),
                    Signal::OdometerMiles(miles) => (Field::Odometer, Raw::DoubleValue(*miles)),
                    Signal::Soc(level) => (Field::Soc, Raw::DoubleValue(*level)),
                };
                Datum {
                    key: key as i32,
                    value: Some(Value { value: Some(value) }),
                }
            })
            .collect();
        let bytes = Payload {
            data,
            created_at: Some(stamp(at)),
            vin: VIN.to_owned(),
            is_resend: false,
        }
        .encode_to_vec();
        let decoded = tesla_fleet_telemetry::decode_vehicle_data(&bytes, &options()).unwrap();
        record(at, "V", bytes, Decoded::VehicleData(decoded))
    }

    fn connected(at: DateTime<Utc>) -> IncomingRecord {
        let bytes = VehicleConnectivity {
            vin: VIN.to_owned(),
            connection_id: SOCKET.to_owned(),
            status: ConnectivityEvent::Connected as i32,
            created_at: Some(stamp(at)),
            network_interface: String::new(),
        }
        .encode_to_vec();
        let decoded = tesla_fleet_telemetry::decode_connectivity(&bytes, &options()).unwrap();
        record(at, "connectivity", bytes, Decoded::Connectivity(decoded))
    }

    struct Replay {
        archive: Archive,
        folded: HashMap<String, Folded>,
    }

    impl Replay {
        fn new(pool: sqlx::PgPool) -> Self {
            Self {
                archive: archive(pool),
                folded: HashMap::new(),
            }
        }

        async fn send(&mut self, record: IncomingRecord) {
            handle_record(&self.archive, &mut self.folded, record)
                .await
                .unwrap();
        }

        /// A Fleet API `vehicle_data` poll while the car is awake.
        async fn poll(&self, at: DateTime<Utc>, shift: Option<&str>, kmh: f64, km: f64, lat: f64) {
            let mut obs = crate::state::Observation::at(at, crate::state::Presence::Online);
            obs.shift_state = shift.map(str::to_owned);
            obs.speed_kmh = Some(kmh);
            obs.power_kw = Some(5.0);
            obs.odometer_km = Some(km);
            obs.battery_level = Some(80.0);
            obs.latitude = Some(lat);
            obs.longitude = Some(20.0);
            crate::ingest::apply_for_vin(&self.archive, VIN, identity(), obs, true, false)
                .await
                .unwrap();
        }

        /// A `vehicle_data` poll that read the battery at `measured`.
        async fn poll_level(&self, at: DateTime<Utc>, level: f64, measured: DateTime<Utc>) {
            let mut obs = crate::state::Observation::at(at, crate::state::Presence::Online);
            obs.shift_state = Some("P".to_owned());
            obs.battery_level = Some(level);
            obs.battery_at = Some(measured);
            crate::ingest::apply_for_vin(&self.archive, VIN, identity(), obs, true, false)
                .await
                .unwrap();
        }

        /// The level in `vehicle_state` (what the REST summary reads) and in the pushed frame.
        async fn levels(&self, pool: &sqlx::PgPool) -> (Option<f64>, Option<f64>) {
            let stored = sqlx::query_scalar(
                "SELECT s.battery_level FROM vehicle_state s
                 JOIN vehicles v ON v.id = s.vehicle_id WHERE v.vin = $1",
            )
            .bind(VIN)
            .fetch_one(pool)
            .await
            .unwrap();
            let slot = self
                .archive
                .runtimes
                .lock()
                .await
                .get(VIN)
                .cloned()
                .unwrap();
            let pushed = slot
                .lock()
                .await
                .published
                .as_ref()
                .and_then(|frame| frame.battery_level);
            (stored, pushed)
        }

        /// Telemetry-only drive: D, ten minutes at about 40 km/h, 0 km/h, then P.
        /// Returns the instant of the P message.
        async fn telemetry_drive(&mut self, start: DateTime<Utc>, odometer: bool) -> DateTime<Utc> {
            let at = |secs: i64| start + Duration::seconds(secs);
            self.send(connected(at(0))).await;
            self.send(vehicle_data(
                at(0),
                &[
                    Signal::Gear(ShiftState::D),
                    Signal::Speed(8.0),
                    Signal::Location(10.0, 20.0),
                ],
            ))
            .await;
            let mut latitude = 10.0;
            let mut miles = 600.0;
            for step in 1..=60_i64 {
                let mut signals = vec![Signal::Speed(if step % 2 == 0 { 40.0 } else { 45.0 })];
                if step % 3 == 0 {
                    latitude += 0.003;
                    miles += 0.12;
                    signals.push(Signal::Location(latitude, 20.0));
                    if odometer {
                        signals.push(Signal::OdometerMiles(miles));
                    }
                }
                self.send(vehicle_data(at(step * 10), &signals)).await;
            }
            self.send(vehicle_data(at(605), &[Signal::Speed(0.0)]))
                .await;
            self.send(vehicle_data(at(608), &[Signal::Gear(ShiftState::P)]))
                .await;
            at(608)
        }
    }

    async fn drive_counts(pool: &sqlx::PgPool) -> (i64, i64) {
        sqlx::query_as(
            "SELECT COUNT(*) FILTER (WHERE end_at IS NULL), COUNT(*) FILTER (WHERE end_at IS NOT NULL)
             FROM drives",
        )
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn telemetry_opener_without_odometer_keeps_the_polled_drive() {
        let Some(db) = TestDb::migrated("tdrop").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let start = Utc::now();
        let at = |secs: i64| start + Duration::seconds(secs);
        // A logger restart empties the fold. The car only re-sends what changed:
        // the gear, speed and location, not the odometer.
        replay.send(connected(at(0))).await;
        replay
            .send(vehicle_data(
                at(0),
                &[
                    Signal::Gear(ShiftState::D),
                    Signal::Speed(8.0),
                    Signal::Location(10.0, 20.0),
                ],
            ))
            .await;
        let mut km = 1000.0;
        let mut latitude = 10.0;
        for secs in (30..=600).step_by(30) {
            km += 0.33;
            latitude += 0.003;
            replay.poll(at(secs), Some("D"), 40.0, km, latitude).await;
        }
        for secs in (630..=720).step_by(30) {
            replay.poll(at(secs), Some("P"), 0.0, km, latitude).await;
        }
        assert_eq!(
            drive_counts(&db.pool).await,
            (0, 1),
            "the real drive is kept"
        );
        let distance: (Option<f64>,) = sqlx::query_as("SELECT distance_km FROM drives")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert!(distance.0.is_some_and(|km| km > 6.0), "{distance:?}");
    }

    /// Telemetry only, the car driving north: speed every 10 s, `Location`
    /// every 30 s. A speed-only message must not store the 30 s old
    /// `Location` at its own time.
    #[tokio::test]
    async fn telemetry_without_location_stores_no_stale_coordinates() {
        let Some(db) = TestDb::migrated("tstale").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let start = Utc::now();
        let at = |secs: i64| start + Duration::seconds(secs);
        let latitude = |secs: i32| 10.0 + 0.0001 * f64::from(secs);
        replay.send(connected(at(0))).await;
        for secs in 0..=120_i32 {
            if secs % 10 == 0 {
                let mut signals = vec![Signal::Gear(ShiftState::D), Signal::Speed(25.0)];
                if secs % 30 == 0 {
                    signals.push(Signal::Location(latitude(secs), 20.0));
                }
                let half = at(secs.into()) + Duration::milliseconds(500);
                replay.send(vehicle_data(half, &signals)).await;
            }
        }
        let track: Vec<(Option<f64>, String)> = sqlx::query_as(
            "SELECT latitude, source FROM positions
             WHERE drive_id IS NOT NULL ORDER BY recorded_at, id",
        )
        .fetch_all(&db.pool)
        .await
        .unwrap();
        assert_eq!(
            drive_counts(&db.pool).await,
            (1, 0),
            "telemetry opens the drive"
        );
        let located: Vec<f64> = track
            .iter()
            .filter(|(_, source)| source == "telemetry")
            .filter_map(|(lat, _)| *lat)
            .collect();
        let expected: Vec<f64> = (0..=4).map(|step| latitude(step * 30)).collect();
        assert_eq!(
            located, expected,
            "one point per Location message, none in between"
        );
        let mut previous = f64::MIN;
        for (lat, source) in &track {
            let Some(lat) = lat else { continue };
            assert!(*lat >= previous, "{source} point jumps back to {lat}");
            previous = *lat;
        }
        let located: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM positions WHERE source = 'telemetry' AND latitude IS NOT NULL",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(located.0 <= 5, "only Location messages carry coordinates");
    }

    #[tokio::test]
    async fn telemetry_only_confirmed_park_closes_after_the_p_window() {
        let Some(db) = TestDb::migrated("tpark").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let park = replay.telemetry_drive(Utc::now(), true).await;
        crate::ingest::expire_drives(&replay.archive, park + Duration::seconds(75))
            .await
            .unwrap();
        assert_eq!(drive_counts(&db.pool).await, (0, 1), "closed 60 s after P");
        let end: (DateTime<Utc>,) = sqlx::query_as("SELECT end_at FROM drives")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert!(
            (end.0 - park).num_milliseconds().abs() <= 1,
            "end is the P message"
        );
    }

    #[tokio::test]
    async fn telemetry_without_odometer_reuses_the_last_known_odometer() {
        let Some(db) = TestDb::migrated("todo").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let start = Utc::now();
        let mut polled = crate::state::Observation::at(start, crate::state::Presence::Online);
        polled.shift_state = Some("P".to_owned());
        polled.speed_kmh = Some(0.0);
        polled.odometer_km = Some(1000.0);
        polled.latitude = Some(10.0);
        polled.longitude = Some(20.0);
        crate::ingest::apply_for_vin(&replay.archive, VIN, identity(), polled, true, false)
            .await
            .unwrap();
        replay.send(connected(start)).await;
        replay
            .send(vehicle_data(
                start + Duration::seconds(5),
                &[
                    Signal::Gear(ShiftState::D),
                    Signal::Speed(8.0),
                    Signal::Location(10.001, 20.0),
                ],
            ))
            .await;
        let opener: (Option<f64>,) = sqlx::query_as(
            "SELECT odometer_km FROM positions WHERE source = 'telemetry' ORDER BY recorded_at LIMIT 1",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(opener.0, Some(1000.0));
    }

    #[tokio::test]
    async fn a_moving_drive_without_any_odometer_is_kept() {
        let Some(db) = TestDb::migrated("tnoodo").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let park = replay.telemetry_drive(Utc::now(), false).await;
        crate::ingest::expire_drives(&replay.archive, park + Duration::seconds(75))
            .await
            .unwrap();
        assert_eq!(
            drive_counts(&db.pool).await,
            (0, 1),
            "40 km/h for ten minutes is a drive"
        );
    }

    #[tokio::test]
    async fn stale_telemetry_cannot_open_a_drive_but_keeps_its_positions() {
        let Some(db) = TestDb::migrated("tstale").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        // Every message is processed more than 30 s after the car stamped it.
        replay
            .telemetry_drive(Utc::now() - Duration::seconds(608 + 40), true)
            .await;
        assert_eq!(drive_counts(&db.pool).await, (0, 0));
        let kept: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM positions WHERE source = 'telemetry'")
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert!(kept.0 > 0, "late samples are stored, not dropped");
    }

    async fn position_counts(pool: &sqlx::PgPool) -> (i64, i64, i64) {
        sqlx::query_as(
            "SELECT
                COUNT(*) FILTER (
                    WHERE latitude IS NULL AND longitude IS NULL
                      AND drive_id IS NULL AND charge_id IS NULL
                ),
                COUNT(*) FILTER (WHERE latitude IS NOT NULL AND longitude IS NOT NULL),
                COUNT(*)
             FROM positions",
        )
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// The folded telemetry observation holds the last level the car sent and carries it on every
    /// later payload. A poll that read a newer level must not be undone by the next gear or speed
    /// message, in the pushed frame or in the stored state.
    #[tokio::test]
    async fn a_telemetry_payload_without_the_level_does_not_undo_a_fresher_poll() {
        let Some(db) = TestDb::migrated("tbatpoll").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let start = Utc::now();
        let at = |secs: i64| start + Duration::seconds(secs);
        replay.send(connected(at(0))).await;
        replay
            .send(vehicle_data(
                at(0),
                &[Signal::Gear(ShiftState::P), Signal::Soc(70.0)],
            ))
            .await;
        replay.poll_level(at(30), 74.0, at(29)).await;
        assert_eq!(replay.levels(&db.pool).await, (Some(74.0), Some(74.0)));
        replay
            .send(vehicle_data(at(40), &[Signal::Gear(ShiftState::P)]))
            .await;
        assert_eq!(replay.levels(&db.pool).await, (Some(74.0), Some(74.0)));
        replay
            .send(vehicle_data(at(50), &[Signal::Soc(73.0)]))
            .await;
        assert_eq!(replay.levels(&db.pool).await, (Some(73.0), Some(73.0)));
    }

    /// The other way round: a poll whose reading is older than the level telemetry already
    /// delivered does not move the level back.
    #[tokio::test]
    async fn a_poll_that_read_the_level_before_telemetry_did_not_replace_it() {
        let Some(db) = TestDb::migrated("tbatold").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let start = Utc::now();
        let at = |secs: i64| start + Duration::seconds(secs);
        replay.send(connected(at(0))).await;
        replay
            .send(vehicle_data(
                at(60),
                &[Signal::Gear(ShiftState::P), Signal::Soc(70.0)],
            ))
            .await;
        replay.poll_level(at(65), 74.0, at(30)).await;
        assert_eq!(replay.levels(&db.pool).await, (Some(70.0), Some(70.0)));
    }

    /// After sleep the car resends SoC, odometer and gear, but not Location
    /// (5 m deadband, no resend). Those values belong in `vehicle_state`.
    #[tokio::test]
    async fn parked_telemetry_without_location_does_not_store_positions() {
        let Some(db) = TestDb::migrated("tidle").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let start = Utc::now();
        let at = |secs: i64| start + Duration::seconds(secs);
        replay.send(connected(at(0))).await;
        for secs in [0_i64, 60, 120, 180, 240, 300] {
            replay
                .send(vehicle_data(
                    at(secs),
                    &[
                        Signal::Gear(ShiftState::P),
                        Signal::Soc(72.0),
                        Signal::OdometerMiles(600.0),
                    ],
                ))
                .await;
        }
        assert_eq!(
            position_counts(&db.pool).await,
            (0, 0, 0),
            "idle resends must not fill positions"
        );
        let state: (Option<f64>, Option<f64>) = sqlx::query_as(
            "SELECT s.battery_level, s.odometer_km
             FROM vehicle_state s
             JOIN vehicles v ON v.id = s.vehicle_id
             WHERE v.vin = $1",
        )
        .bind(VIN)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(state.0, Some(72.0));
        assert!(
            state
                .1
                .is_some_and(|km| (km - 600.0 * crate::units::MILES_TO_KM).abs() < 0.1)
        );

        replay
            .send(vehicle_data(
                at(360),
                &[
                    Signal::Gear(ShiftState::P),
                    Signal::Location(10.0, 20.0),
                    Signal::Soc(72.0),
                ],
            ))
            .await;
        let (idle_null, located, total) = position_counts(&db.pool).await;
        assert_eq!(idle_null, 0);
        assert_eq!(located, 1);
        assert_eq!(total, 1);
        assert_eq!(drive_counts(&db.pool).await, (0, 0), "still parked");
    }

    #[tokio::test]
    async fn telemetry_resends_after_park_do_not_leave_idle_null_positions() {
        let Some(db) = TestDb::migrated("tidle2").await else {
            return;
        };
        let mut replay = Replay::new(db.pool.clone());
        let park = replay.telemetry_drive(Utc::now(), true).await;
        crate::ingest::expire_drives(&replay.archive, park + Duration::seconds(75))
            .await
            .unwrap();
        assert_eq!(drive_counts(&db.pool).await, (0, 1));
        let before = position_counts(&db.pool).await;
        for secs in [90_i64, 150, 210, 300] {
            replay
                .send(vehicle_data(
                    park + Duration::seconds(secs),
                    &[
                        Signal::Gear(ShiftState::P),
                        Signal::Soc(70.0),
                        Signal::OdometerMiles(607.2),
                    ],
                ))
                .await;
        }
        let after = position_counts(&db.pool).await;
        assert_eq!(
            after.0, before.0,
            "parked resends must not add unattached null positions"
        );
        assert_eq!(after.1, before.1, "no new located points either");
    }
}

/// Control states (climate, locks, openings) streamed by the car, and when each was seen.
#[cfg(test)]
mod control_state_tests {
    use super::{apply_field, fold_datums, subscription};
    use crate::state::{Observation, Presence};
    use chrono::{DateTime, Utc};
    use tesla_fleet_telemetry::proto::vehicle_data::{
        Doors, Field, HvacPowerState, SentryModeState, WindowState,
    };
    use tesla_fleet_telemetry::{DatumValue, DecodedDatum, FieldKey, TypedEnum};

    const CONTROL_FIELDS: [&str; 10] = [
        "HvacPower",
        "Locked",
        "SentryMode",
        "DoorState",
        "FdWindow",
        "FpWindow",
        "RdWindow",
        "RpWindow",
        "PreconditioningEnabled",
        "BatteryHeaterOn",
    ];

    fn at() -> DateTime<Utc> {
        DateTime::<Utc>::from_timestamp(1_700_000_000, 0).unwrap()
    }

    fn datum(field: Field, value: DatumValue) -> DecodedDatum {
        DecodedDatum {
            field: FieldKey::Known(field),
            value,
        }
    }

    /// What the screens show live must not wait on the car's own pacing: each field is sent at
    /// most this often, on change (Tesla bills streamed signals, 150 000 per USD, and sends a
    /// field only when its value changed and its interval elapsed).
    /// The heading arrow of the overview follows the car: `GpsHeading` (degrees, 0 = north,
    /// clockwise) has to be streamed, or the arrow keeps the heading of the last `vehicle_data`
    /// poll (every `POLL_TELEMETRY_FALLBACK_SECS` while telemetry is fresh).
    #[test]
    fn the_subscription_streams_the_heading() {
        let request = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        let heading = request
            .config
            .fields
            .get("GpsHeading")
            .expect("GpsHeading is not subscribed");
        assert!((1..=2).contains(&heading.interval_seconds));
        assert_eq!(heading.minimum_delta, Some(5.0));
        assert!(crate::telemetry::SUBSCRIBED_FIELDS.contains(&"GpsHeading"));
    }

    #[test]
    fn displayed_live_fields_are_streamed_at_short_intervals() {
        let request = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        let fields = &request.config.fields;
        for (name, longest) in [
            ("VehicleSpeed", 1),
            ("Gear", 1),
            ("Location", 3),
            ("DetailedChargeState", 5),
            ("ChargeState", 5),
            ("ACChargingPower", 5),
            ("DCChargingPower", 5),
            ("Soc", 10),
            ("RatedRange", 10),
            ("IdealBatteryRange", 10),
            ("Odometer", 10),
            ("DCChargingEnergyIn", 10),
            ("ChargeLimitSoc", 10),
            ("InsideTemp", 10),
            ("OutsideTemp", 10),
            ("TimeToFullCharge", 30),
        ] {
            let seconds = fields[name].interval_seconds;
            assert!(
                (1..=longest).contains(&seconds),
                "{name} is sent at most every {seconds} s, expected {longest} s or less"
            );
        }
    }

    /// The car sends a field only once it moved by `minimum_delta` since the last one sent (or
    /// after the resend), so the deadband is the lag of the level on screen: one point is minutes
    /// of an AC charge. A tenth of a point keeps the displayed whole percent within one interval
    /// of the car, for a few hundred more signals an hour while driving.
    #[test]
    fn the_battery_level_is_streamed_with_a_fine_deadband() {
        let request = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        let soc = &request.config.fields["Soc"];
        assert_eq!(soc.interval_seconds, 10);
        assert!(
            soc.minimum_delta.is_some_and(|delta| delta <= 0.1),
            "Soc deadband is {:?} points",
            soc.minimum_delta
        );
        assert_eq!(soc.resend_interval_seconds, Some(300));
    }

    #[test]
    fn the_subscription_streams_every_control_state_without_a_deadband() {
        let request = subscription(
            "logger.example",
            4443,
            "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
            &["TEST00000000VIN01".to_owned()],
        )
        .unwrap();
        let fields = &request.config.fields;
        for name in CONTROL_FIELDS {
            let field = fields
                .get(name)
                .unwrap_or_else(|| panic!("{name} is not subscribed"));
            assert_eq!(field.interval_seconds, 1, "{name}");
            assert_eq!(field.minimum_delta, None, "{name}");
            assert_eq!(field.resend_interval_seconds, Some(900), "{name}");
        }
    }

    #[test]
    fn sentry_mode_arrives_as_an_enum_off_or_any_active_state() {
        let mut obs = Observation::at(at(), Presence::Online);
        let sentry = |state| DatumValue::SentryModeState(TypedEnum::Known(state));
        apply_field(
            &mut obs,
            FieldKey::Known(Field::SentryMode),
            &sentry(SentryModeState::Off),
            true,
        );
        assert_eq!(obs.sentry_mode, Some(false));
        apply_field(
            &mut obs,
            FieldKey::Known(Field::SentryMode),
            &sentry(SentryModeState::Armed),
            true,
        );
        assert_eq!(obs.sentry_mode, Some(true));
        apply_field(
            &mut obs,
            FieldKey::Known(Field::SentryMode),
            &sentry(SentryModeState::Idle),
            true,
        );
        assert_eq!(obs.sentry_mode, Some(true));
        apply_field(
            &mut obs,
            FieldKey::Known(Field::SentryMode),
            &sentry(SentryModeState::Unknown),
            true,
        );
        assert_eq!(
            obs.sentry_mode,
            Some(true),
            "an unknown state keeps the last reading"
        );
    }

    #[test]
    fn hvac_off_ends_preconditioning() {
        let mut obs = Observation::at(at(), Presence::Online);
        let hvac = |state| DatumValue::HvacPower(TypedEnum::Known(state));
        apply_field(
            &mut obs,
            FieldKey::Known(Field::HvacPower),
            &hvac(HvacPowerState::Precondition),
            true,
        );
        assert_eq!(obs.is_preconditioning, Some(true));
        apply_field(
            &mut obs,
            FieldKey::Known(Field::HvacPower),
            &hvac(HvacPowerState::Off),
            true,
        );
        assert_eq!(obs.climate_on, Some(false));
        assert_eq!(obs.is_preconditioning, Some(false));
    }

    #[test]
    fn each_control_state_is_stamped_with_the_payload_time_it_came_in() {
        let mut obs = Observation::at(at(), Presence::Online);
        fold_datums(
            &mut obs,
            &[
                datum(
                    Field::HvacPower,
                    DatumValue::HvacPower(TypedEnum::Known(HvacPowerState::On)),
                ),
                datum(Field::Locked, DatumValue::Boolean(true)),
                datum(
                    Field::FdWindow,
                    DatumValue::WindowState(TypedEnum::Known(WindowState::Closed)),
                ),
                datum(
                    Field::DoorState,
                    DatumValue::Doors(Doors {
                        trunk_rear: true,
                        ..Doors::default()
                    }),
                ),
            ],
            true,
        );
        assert_eq!(obs.seen.climate_on, Some(at()));
        assert_eq!(obs.seen.locked, Some(at()));
        assert_eq!(obs.seen.fd_window, Some(at()));
        assert_eq!(obs.seen.rt, Some(at()));
        assert_eq!(obs.seen.ft, Some(at()));
        assert_eq!(obs.seen.sentry_mode, None, "not in the payload");
        assert_eq!(obs.seen.fp_window, None, "not in the payload");

        // A later payload without the lock keeps the lock's own time.
        let later = at() + chrono::Duration::seconds(30);
        obs.at = later;
        fold_datums(
            &mut obs,
            &[datum(
                Field::SentryMode,
                DatumValue::SentryModeState(TypedEnum::Known(SentryModeState::Off)),
            )],
            true,
        );
        assert_eq!(obs.seen.locked, Some(at()));
        assert_eq!(obs.seen.sentry_mode, Some(later));
    }

    #[test]
    fn charge_states_are_stamped_too() {
        use tesla_fleet_telemetry::proto::vehicle_data::{
            ChargePortLatchValue, DetailedChargeStateValue,
        };
        let mut obs = Observation::at(at(), Presence::Online);
        fold_datums(
            &mut obs,
            &[
                datum(
                    Field::DetailedChargeState,
                    DatumValue::DetailedChargeState(TypedEnum::Known(
                        DetailedChargeStateValue::DetailedChargeStateStopped,
                    )),
                ),
                datum(Field::ChargeLimitSoc, DatumValue::Int(80)),
                datum(Field::ChargePortDoorOpen, DatumValue::Boolean(true)),
                datum(
                    Field::ChargePortLatch,
                    DatumValue::ChargePortLatch(TypedEnum::Known(
                        ChargePortLatchValue::ChargePortLatchEngaged,
                    )),
                ),
            ],
            true,
        );
        assert_eq!(obs.seen.charging_state, Some(at()));
        assert_eq!(obs.seen.charge_limit_soc, Some(at()));
        assert_eq!(obs.seen.charge_port_door_open, Some(at()));
        assert_eq!(obs.plugged_in, Some(true));
        assert_eq!(obs.seen.plugged_in, Some(at()));
    }

    #[test]
    fn an_undecodable_value_is_not_stamped() {
        let mut obs = Observation::at(at(), Presence::Online);
        apply_field(
            &mut obs,
            FieldKey::Known(Field::Locked),
            &DatumValue::Int(3),
            true,
        );
        assert_eq!(obs.seen.locked, None);
    }
}
