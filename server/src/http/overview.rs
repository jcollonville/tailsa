// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Data behind the overview car card and the fleet cards.

use chrono::{DateTime, Datelike, Duration, TimeZone, Utc};
use chrono_tz::Tz;

use super::car::Look;
use serde::Serialize;
use utoipa::ToSchema;

use super::contract::PlaceJson;
use super::format::{self, Place};
use super::markup::{CarCard, Status};
use super::viz::{MiniMap, mini_map_empty_model, mini_map_model};
use crate::app::AppState;
use crate::charge_schedule::{ChargeWindow, next_start_local};
use crate::geofence::{Fence, haversine_m, matching_geofence};
use crate::rdp::rdp_limit;

#[derive(sqlx::FromRow, Default)]
struct Live {
    model: Option<String>,
    exterior_color: Option<String>,
    wheel_type: Option<String>,
    wheel_render: Option<String>,
    marketing_name: Option<String>,
    trim_badging: Option<String>,
    activity: Option<String>,
    battery_level: Option<f64>,
    rated_range_km: Option<f64>,
    est_range_km: Option<f64>,
    odometer_km: Option<f64>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    heading_deg: Option<f64>,
    speed_kmh: Option<f64>,
    shift_state: Option<String>,
    inside_temp_c: Option<f64>,
    outside_temp_c: Option<f64>,
    locked: Option<bool>,
    sentry_mode: Option<bool>,
    charging_state: Option<String>,
    charger_power_kw: Option<f64>,
    charge_energy_added_kwh: Option<f64>,
    charge_limit_soc: Option<f64>,
    time_to_full_charge_h: Option<f64>,
    plugged_in: Option<bool>,
    scheduled_charging_mode: Option<String>,
    scheduled_charging_start_time: Option<i32>,
    scheduled_departure_time: Option<i32>,
    off_peak_charging_enabled: Option<bool>,
    off_peak_hours_end_time: Option<i32>,
    is_dc: Option<bool>,
    software_version: Option<String>,
    last_poll_at: Option<DateTime<Utc>>,
    last_data_at: Option<DateTime<Utc>>,
}

async fn live(app: &AppState, id: i64) -> Live {
    sqlx::query_as::<_, Live>(
        "SELECT v.model, v.exterior_color, v.wheel_type, v.wheel_render, v.marketing_name, v.trim_badging,
                s.activity, s.battery_level, s.rated_range_km, s.est_range_km, s.odometer_km,
                s.latitude, s.longitude, s.heading_deg, s.speed_kmh, s.shift_state,
                s.inside_temp_c, s.outside_temp_c, s.locked, s.sentry_mode,
                s.charging_state, s.charger_power_kw, s.charge_energy_added_kwh,
                s.charge_limit_soc, s.time_to_full_charge_h, s.plugged_in, s.is_dc,
                s.scheduled_charging_mode, s.scheduled_charging_start_time,
                s.scheduled_departure_time, s.off_peak_charging_enabled,
                s.off_peak_hours_end_time,
                s.software_version, s.last_poll_at, s.last_data_at
         FROM vehicles v
         LEFT JOIN vehicle_state s ON s.vehicle_id = v.id
         WHERE v.id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

impl Live {
    fn look(&self, renders: bool) -> Look {
        let look = Look::from(self.model.as_deref(), self.exterior_color.as_deref());
        if renders {
            look.with_render(self.exterior_color.as_deref(), self.wheel_type.as_deref())
                .with_wheel_choice(self.wheel_render.as_deref())
        } else {
            look
        }
    }

    fn status(&self) -> Status {
        Status::from(
            self.activity.as_deref(),
            self.charging_state.as_deref(),
            self.plugged_in,
        )
    }

    fn schedule(&self) -> Option<format::Schedule> {
        format::schedule(
            self.scheduled_charging_mode.as_deref(),
            self.scheduled_charging_start_time,
            self.scheduled_departure_time,
            self.off_peak_charging_enabled,
            self.off_peak_hours_end_time,
        )
    }

    /// Start minute of the legacy schedule, when the car reports one.
    fn legacy_charge_minute(&self) -> Option<u16> {
        self.schedule().and_then(|schedule| schedule.charge_minute)
    }
}

/// What the car render route should fetch for this vehicle, from its stored model,
/// paint and wheels.
pub(super) async fn render_spec(app: &AppState, id: i64) -> Option<super::render::Spec> {
    let state = live(app, id).await;
    state.look(true).render
}

/// Last known position: the live state, then the newest archived point.
async fn position(app: &AppState, id: i64, state: &Live) -> Option<(f64, f64)> {
    if let (Some(lat), Some(lon)) = (state.latitude, state.longitude) {
        return Some((lat, lon));
    }
    sqlx::query_as::<_, (f64, f64)>(
        "SELECT latitude, longitude FROM positions
         WHERE vehicle_id = $1 AND recorded_at >= $2
           AND latitude IS NOT NULL AND longitude IS NOT NULL
         ORDER BY recorded_at DESC LIMIT 1",
    )
    .bind(id)
    .bind(Utc::now() - Duration::days(30))
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten()
}

/// Geofence name, else the nearest cached address within 250 m.
async fn place_at(app: &AppState, lat: f64, lon: f64) -> Option<Place> {
    let fences: Vec<(i64, String, f64, f64, f64)> =
        sqlx::query_as("SELECT id, name, latitude, longitude, radius_m FROM geofences")
            .fetch_all(&app.inner.db)
            .await
            .unwrap_or_default();
    let shapes: Vec<Fence> = fences
        .iter()
        .map(|(id, _, latitude, longitude, radius_m)| Fence {
            id: *id,
            latitude: *latitude,
            longitude: *longitude,
            radius_m: *radius_m,
        })
        .collect();
    let fence = matching_geofence(lat, lon, &shapes).and_then(|id| {
        fences
            .iter()
            .find(|row| row.0 == id)
            .map(|row| row.1.clone())
    });
    let span_lat = 0.003;
    let span_lon = 0.003 / lat.to_radians().cos().max(0.05);
    let address: Option<(String, f64, f64)> = sqlx::query_as(
        "SELECT display_name, latitude, longitude FROM addresses
         WHERE display_name IS NOT NULL
           AND latitude BETWEEN $1 - $3 AND $1 + $3
           AND longitude BETWEEN $2 - $4 AND $2 + $4
         ORDER BY power(latitude - $1, 2) + power((longitude - $2) * cos(radians($1)), 2)
         LIMIT 1",
    )
    .bind(lat)
    .bind(lon)
    .bind(span_lat)
    .bind(span_lon)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten();
    let address = address
        .filter(|(_, a_lat, a_lon)| haversine_m(lat, lon, *a_lat, *a_lon) <= 250.0)
        .map(|(name, _, _)| name);
    Place::from(address.as_deref(), fence.as_deref())
}

const NEARBY_POSITIONS_SQL: &str = "SELECT drive_id, latitude, longitude FROM positions
     WHERE drive_id = ANY($1)
       AND recorded_at >= $2 AND recorded_at <= $3
       AND latitude BETWEEN $4 - $6 AND $4 + $6
       AND longitude BETWEEN $5 - $7 AND $5 + $7
     ORDER BY drive_id, recorded_at
     LIMIT 60000";

/// Recent drives that pass near the car, as separate polylines.
///
/// `positions` is range-partitioned by month, and a `drive_id IN (SELECT ...)`
/// filter cannot be pruned: Postgres then scans every partition. The window of
/// the newest drives is read first so the position query carries plain
/// `recorded_at` bounds, which prune to the one or two months that matter.
async fn nearby_tracks(app: &AppState, id: i64, lat: f64, lon: f64) -> Vec<Vec<(f64, f64)>> {
    let span_lat = 0.03;
    let span_lon = 0.045 / lat.to_radians().cos().max(0.05);
    let drives: Vec<(i64, DateTime<Utc>, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT id, start_at, end_at FROM drives
         WHERE vehicle_id = $1 AND deleted_at IS NULL
         ORDER BY start_at DESC LIMIT 30",
    )
    .bind(id)
    .fetch_all(&app.inner.db)
    .await
    .unwrap_or_default();
    let Some(first) = drives.iter().map(|drive| drive.1).min() else {
        return Vec::new();
    };
    let from = first - Duration::minutes(10);
    let until = drives
        .iter()
        .map(|drive| drive.2.unwrap_or_else(Utc::now))
        .max()
        .map_or(first, |last| last + Duration::minutes(10));
    let drive_ids: Vec<i64> = drives.iter().map(|drive| drive.0).collect();
    let rows: Vec<(i64, f64, f64)> = sqlx::query_as(NEARBY_POSITIONS_SQL)
        .bind(&drive_ids)
        .bind(from)
        .bind(until)
        .bind(lat)
        .bind(lon)
        .bind(span_lat)
        .bind(span_lon)
        .fetch_all(&app.inner.db)
        .await
        .unwrap_or_default();
    let mut tracks: Vec<Vec<(f64, f64)>> = Vec::new();
    let mut last: Option<(i64, f64, f64)> = None;
    for (drive, p_lat, p_lon) in rows {
        let jump = last.is_none_or(|(prev, prev_lat, prev_lon)| {
            prev != drive || haversine_m(prev_lat, prev_lon, p_lat, p_lon) > 400.0
        });
        if jump {
            tracks.push(Vec::new());
        }
        if let Some(track) = tracks.last_mut() {
            track.push((p_lat, p_lon));
        }
        last = Some((drive, p_lat, p_lon));
    }
    tracks
        .into_iter()
        .filter(|track| track.len() >= 2)
        .map(|track| {
            let flat: Vec<[f64; 2]> = track.iter().map(|(a, b)| [*a, *b]).collect();
            rdp_limit(&flat, 90)
                .into_iter()
                .filter_map(|index| track.get(index).copied())
                .collect()
        })
        .collect()
}

/// Next start of the app's charge schedules in the car's clock, for a car waiting on its cable.
///
/// The schedules carry no position here (dropped when parsed), so they are trusted only while
/// the car is plugged.
fn app_schedule_start(
    cable: Option<crate::state::CableStatus>,
    windows: &[ChargeWindow],
    now: DateTime<Utc>,
    zone: Tz,
) -> Option<chrono::NaiveDateTime> {
    // The cable state, not the displayed status: a plugged car that is asleep or offline
    // (`activity` is tested before « plugged » there) still waits for its scheduled charge.
    if cable != Some(crate::state::CableStatus::Plugged) {
        return None;
    }
    next_start_local(windows, now.with_timezone(&zone).naive_local())
}

pub(super) async fn car_card(app: &AppState, id: i64) -> CarCard {
    let state = live(app, id).await;
    let status = state.status();
    let now = Utc::now();
    let position = position(app, id, &state).await;
    let place = match position {
        Some((lat, lon)) => place_at(app, lat, lon).await,
        None => None,
    };
    let map = match position {
        Some((lat, lon)) => {
            let tracks = nearby_tracks(app, id, lat, lon).await;
            mini_map_model(&MiniMap {
                lat,
                lon,
                heading: state.heading_deg,
                moving: status == Status::Driving,
                tracks: &tracks,
            })
        }
        None => mini_map_empty_model(),
    };
    let fresh = {
        let blocked = crate::budget::gate(&app.inner.db, super::api::budget_query(app, now))
            .await
            .blocks_vehicle_data();
        !blocked || super::api::telemetry_fresh(&app.inner.archive, id).await
    };
    let cable =
        crate::state::publish_charge(state.charging_state.as_deref(), state.plugged_in, fresh);
    let vin = sqlx::query_scalar::<_, String>("SELECT vin FROM vehicles WHERE id = $1")
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .ok()
        .flatten();
    let windows = match vin.as_deref() {
        Some(vin) if cable.status == Some(crate::state::CableStatus::Plugged) => {
            app.inner.archive.charge_windows(vin).await
        }
        _ => Vec::new(),
    };
    let zone = format::zone(app, Some(id)).await;
    let planned = app_schedule_start(cable.status, &windows, now, zone);
    let data_source = match vin {
        Some(vin) => crate::telemetry_health::data_source(
            app.inner.archive.telemetry.is_some(),
            app.inner.archive.reported_data_source(&vin).await,
        ),
        None => crate::telemetry_health::DataSource::Polling,
    };
    let charging = status == Status::Charging;
    let seen = state.last_data_at.or(state.last_poll_at);
    let trim = state
        .marketing_name
        .clone()
        .or_else(|| state.trim_badging.clone())
        .filter(|text| !text.is_empty());
    CarCard {
        look: state.look(app.inner.car_renders.enabled()),
        trim,
        status,
        battery_pct: state.battery_level,
        limit_pct: state.charge_limit_soc,
        range_km: state.rated_range_km.or(state.est_range_km),
        speed_kmh: crate::units::speed_shown_kmh(state.speed_kmh, state.shift_state.as_deref())
            .filter(|_| status == Status::Driving),
        charger_power_kw: state.charger_power_kw.filter(|kw| charging && *kw > 0.0),
        charge_energy_added_kwh: state
            .charge_energy_added_kwh
            .filter(|kwh| charging && *kwh > 0.0),
        time_to_full_s: state
            .time_to_full_charge_h
            .filter(|hours| charging && *hours > 0.0)
            .map(format::hours_to_seconds),
        is_dc: state.is_dc,
        schedule: format::with_charge_at(
            format::with_cable(
                format::with_next_start(
                    state.schedule(),
                    planned.map(crate::charge_schedule::minute_of_day),
                ),
                cable.status == Some(crate::state::CableStatus::Plugged),
            ),
            Some(now.with_timezone(&zone).naive_local()),
            planned,
            state.legacy_charge_minute(),
            zone,
        ),
        locked: state.locked,
        inside_temp_c: state.inside_temp_c,
        outside_temp_c: state.outside_temp_c,
        odometer_km: state.odometer_km,
        sentry: state.sentry_mode,
        software_version: state
            .software_version
            .clone()
            .filter(|text| !text.is_empty()),
        charge_unknown: cable.stale,
        data_source,
        map,
        place,
        updated_iso: seen.map(|at| at.to_rfc3339()),
    }
}

pub(super) async fn telemetry_notice(
    app: &AppState,
    id: i64,
) -> Option<crate::telemetry_health::HealthNotice> {
    app.inner.archive.telemetry.as_ref()?;
    let vin: String = sqlx::query_scalar("SELECT vin FROM vehicles WHERE id = $1")
        .bind(id)
        .fetch_optional(&app.inner.db)
        .await
        .ok()
        .flatten()?;
    let activity: Option<String> =
        sqlx::query_scalar("SELECT activity FROM vehicle_state WHERE vehicle_id = $1")
            .bind(id)
            .fetch_optional(&app.inner.db)
            .await
            .ok()
            .flatten();
    let asleep = activity.as_deref() == Some("asleep");
    let online = matches!(
        activity.as_deref(),
        Some("online" | "driving" | "charging" | "updating")
    );
    let health = app.inner.archive.vehicle_health(&vin, asleep, online).await;
    health.notice()
}

#[derive(sqlx::FromRow)]
struct LastDrive {
    id: i64,
    start_at: DateTime<Utc>,
    end_at: Option<DateTime<Utc>>,
    distance_km: Option<f64>,
    duration_s: Option<i32>,
    energy_kwh: Option<f64>,
    start_address: Option<String>,
    end_address: Option<String>,
    start_geofence: Option<String>,
    end_geofence: Option<String>,
}

fn place_json(place: Option<Place>) -> Option<PlaceJson> {
    place.map(PlaceJson::from)
}

/// The newest drive, for the overview.
#[derive(Serialize, ToSchema)]
pub(crate) struct RecentDriveJson {
    pub id: i64,
    pub start_at: DateTime<Utc>,
    /// Still in progress.
    pub open: bool,
    pub from: Option<PlaceJson>,
    /// Absent while the drive is in progress, or when the place is unknown.
    pub to: Option<PlaceJson>,
    pub distance_km: Option<f64>,
    pub duration_s: Option<i32>,
    pub wh_per_km: Option<f64>,
}

/// The newest charge, for the overview.
#[derive(Serialize, ToSchema)]
pub(crate) struct RecentChargeJson {
    pub id: i64,
    pub start_at: DateTime<Utc>,
    pub open: bool,
    pub place: Option<PlaceJson>,
    pub energy_added_kwh: Option<f64>,
    /// Elapsed time so far while the charge is in progress.
    pub duration_s: Option<i64>,
    pub start_battery_level: Option<f64>,
    pub end_battery_level: Option<f64>,
    pub is_dc: Option<bool>,
}

/// This month's totals for one vehicle, since the first in the car's zone.
#[derive(Serialize, ToSchema, Default)]
pub(crate) struct MonthJson {
    pub distance_km: f64,
    pub drives: i64,
    pub wh_per_km: Option<f64>,
    pub energy_charged_kwh: f64,
    /// Absent when no charge has a cost.
    pub cost: Option<f64>,
}

pub(super) async fn recent_drive(app: &AppState, id: i64) -> Option<RecentDriveJson> {
    let energy = super::stats::drive_energy_sql("d", "v");
    let row: LastDrive = sqlx::query_as(&format!(
        "SELECT d.id, d.start_at, d.end_at, d.distance_km, d.duration_s, {energy} AS energy_kwh,
                sa.display_name AS start_address, ea.display_name AS end_address,
                sf.name AS start_geofence, ef.name AS end_geofence
         FROM drives d
         JOIN vehicles v ON v.id = d.vehicle_id
         LEFT JOIN addresses sa ON sa.id = d.start_address_id
         LEFT JOIN addresses ea ON ea.id = d.end_address_id
         LEFT JOIN geofences sf ON sf.id = d.start_geofence_id
         LEFT JOIN geofences ef ON ef.id = d.end_geofence_id
         WHERE d.vehicle_id = $1 AND d.deleted_at IS NULL
         ORDER BY d.start_at DESC LIMIT 1"
    ))
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten()?;
    let open = row.end_at.is_none();
    Some(RecentDriveJson {
        id: row.id,
        start_at: row.start_at,
        open,
        from: place_json(Place::from(
            row.start_address.as_deref(),
            row.start_geofence.as_deref(),
        )),
        to: if open {
            None
        } else {
            place_json(Place::from(
                row.end_address.as_deref(),
                row.end_geofence.as_deref(),
            ))
        },
        distance_km: row.distance_km,
        duration_s: row.duration_s,
        wh_per_km: format::efficiency(row.energy_kwh, row.distance_km),
    })
}

#[derive(sqlx::FromRow)]
struct LastCharge {
    id: i64,
    start_at: DateTime<Utc>,
    end_at: Option<DateTime<Utc>>,
    energy_added_kwh: Option<f64>,
    duration_s: Option<i32>,
    start_battery_level: Option<f64>,
    end_battery_level: Option<f64>,
    is_dc: Option<bool>,
    address: Option<String>,
    geofence: Option<String>,
}

pub(super) async fn recent_charge(app: &AppState, id: i64) -> Option<RecentChargeJson> {
    let row: LastCharge = sqlx::query_as(
        "SELECT c.id, c.start_at, c.end_at, c.energy_added_kwh, c.duration_s,
                c.start_battery_level, c.end_battery_level, c.is_dc,
                a.display_name AS address, g.name AS geofence
         FROM charges c
         LEFT JOIN addresses a ON a.id = c.address_id
         LEFT JOIN geofences g ON g.id = c.geofence_id
         WHERE c.vehicle_id = $1 AND c.deleted_at IS NULL
         ORDER BY c.start_at DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten()?;
    let open = row.end_at.is_none();
    let duration_s = row
        .duration_s
        .map(i64::from)
        .or_else(|| open.then(|| (Utc::now() - row.start_at).num_seconds()));
    Some(RecentChargeJson {
        id: row.id,
        start_at: row.start_at,
        open,
        place: place_json(Place::from(row.address.as_deref(), row.geofence.as_deref())),
        energy_added_kwh: row.energy_added_kwh,
        duration_s,
        start_battery_level: row.start_battery_level,
        end_battery_level: row.end_battery_level,
        is_dc: row.is_dc,
    })
}

/// Where the car is: its last known position and the place there.
#[derive(Serialize, ToSchema)]
pub(crate) struct LocationJson {
    pub latitude: f64,
    pub longitude: f64,
    pub heading_deg: Option<f64>,
    pub speed_kmh: Option<f64>,
    pub place: Option<PlaceJson>,
    /// Full address from the reverse-geocoding cache, when there is one.
    pub address: Option<String>,
    /// Last time the car reported data.
    pub updated_at: Option<String>,
}

pub(super) async fn location(app: &AppState, id: i64) -> Option<LocationJson> {
    let state = live(app, id).await;
    let (lat, lon) = position(app, id, &state).await?;
    let place = place_at(app, lat, lon).await;
    let address = place.as_ref().and_then(|place| {
        if place.geofence {
            place.detail.clone()
        } else {
            Some(match &place.detail {
                Some(detail) if !detail.contains(&place.name) => {
                    format!("{}, {detail}", place.name)
                }
                Some(detail) => detail.clone(),
                None => place.name.clone(),
            })
        }
    });
    Some(LocationJson {
        latitude: lat,
        longitude: lon,
        heading_deg: state.heading_deg,
        speed_kmh: crate::units::speed_shown_kmh(state.speed_kmh, state.shift_state.as_deref()),
        place: place.map(PlaceJson::from),
        address,
        updated_at: state
            .last_data_at
            .or(state.last_poll_at)
            .map(|at| at.to_rfc3339()),
    })
}

/// Tyre pressures, in bar.
#[derive(Serialize, ToSchema)]
pub(crate) struct TyresJson {
    pub front_left: Option<f64>,
    pub front_right: Option<f64>,
    pub rear_left: Option<f64>,
    pub rear_right: Option<f64>,
}

/// Counts over everything recorded for a vehicle.
#[derive(Serialize, ToSchema)]
pub(crate) struct TotalsJson {
    pub drives: i64,
    pub distance_km: f64,
    pub charges: i64,
    pub energy_added_kwh: f64,
}

/// What the car says about one wheel, beside its pressure.
#[derive(Serialize, ToSchema)]
pub(crate) struct TyreJson {
    /// When the car last measured this wheel.
    pub last_seen_at: Option<DateTime<Utc>>,
    /// The car flags a pressure slightly outside its nominal range.
    pub soft_warning: Option<bool>,
    /// The car flags a pressure severely outside its nominal range.
    pub hard_warning: Option<bool>,
}

/// Tyre detail from the car's TPMS; each field is null until the car has reported it.
#[derive(Serialize, ToSchema)]
pub(crate) struct TyresDetailJson {
    pub front_left: TyreJson,
    pub front_right: TyreJson,
    pub rear_left: TyreJson,
    pub rear_right: TyreJson,
    /// Recommended cold pressure of the front tyres, in bar.
    pub recommended_front_bar: Option<f64>,
    /// Recommended cold pressure of the rear tyres, in bar.
    pub recommended_rear_bar: Option<f64>,
}

pub(super) struct Extra {
    pub climate_on: Option<bool>,
    pub tyres: Option<TyresJson>,
    pub tyres_detail: Option<TyresDetailJson>,
    pub update_available: bool,
}

#[derive(sqlx::FromRow)]
struct ExtraRow {
    climate_on: Option<bool>,
    tpms_pressure_fl: Option<f64>,
    tpms_pressure_fr: Option<f64>,
    tpms_pressure_rl: Option<f64>,
    tpms_pressure_rr: Option<f64>,
    tpms_last_seen_fl: Option<DateTime<Utc>>,
    tpms_last_seen_fr: Option<DateTime<Utc>>,
    tpms_last_seen_rl: Option<DateTime<Utc>>,
    tpms_last_seen_rr: Option<DateTime<Utc>>,
    tpms_soft_warning_fl: Option<bool>,
    tpms_soft_warning_fr: Option<bool>,
    tpms_soft_warning_rl: Option<bool>,
    tpms_soft_warning_rr: Option<bool>,
    tpms_hard_warning_fl: Option<bool>,
    tpms_hard_warning_fr: Option<bool>,
    tpms_hard_warning_rl: Option<bool>,
    tpms_hard_warning_rr: Option<bool>,
    tpms_rcp_front_bar: Option<f64>,
    tpms_rcp_rear_bar: Option<f64>,
    update_status: Option<String>,
}

impl ExtraRow {
    fn tyres(&self) -> Option<TyresJson> {
        [
            self.tpms_pressure_fl,
            self.tpms_pressure_fr,
            self.tpms_pressure_rl,
            self.tpms_pressure_rr,
        ]
        .iter()
        .any(Option::is_some)
        .then_some(TyresJson {
            front_left: self.tpms_pressure_fl,
            front_right: self.tpms_pressure_fr,
            rear_left: self.tpms_pressure_rl,
            rear_right: self.tpms_pressure_rr,
        })
    }

    /// `None` while the car has reported none of the detail, so a client can tell an older
    /// state from a car whose detail is all unknown.
    fn tyres_detail(&self) -> Option<TyresDetailJson> {
        let wheel = |last_seen_at, soft_warning, hard_warning| TyreJson {
            last_seen_at,
            soft_warning,
            hard_warning,
        };
        let detail = TyresDetailJson {
            front_left: wheel(
                self.tpms_last_seen_fl,
                self.tpms_soft_warning_fl,
                self.tpms_hard_warning_fl,
            ),
            front_right: wheel(
                self.tpms_last_seen_fr,
                self.tpms_soft_warning_fr,
                self.tpms_hard_warning_fr,
            ),
            rear_left: wheel(
                self.tpms_last_seen_rl,
                self.tpms_soft_warning_rl,
                self.tpms_hard_warning_rl,
            ),
            rear_right: wheel(
                self.tpms_last_seen_rr,
                self.tpms_soft_warning_rr,
                self.tpms_hard_warning_rr,
            ),
            recommended_front_bar: self.tpms_rcp_front_bar,
            recommended_rear_bar: self.tpms_rcp_rear_bar,
        };
        let wheels = [
            &detail.front_left,
            &detail.front_right,
            &detail.rear_left,
            &detail.rear_right,
        ];
        let any = wheels.iter().any(|tyre| {
            tyre.last_seen_at.is_some()
                || tyre.soft_warning.is_some()
                || tyre.hard_warning.is_some()
        }) || detail.recommended_front_bar.is_some()
            || detail.recommended_rear_bar.is_some();
        any.then_some(detail)
    }
}

/// State fields the car card adds to the summary.
pub(super) async fn extra(app: &AppState, id: i64) -> Extra {
    let row: Option<ExtraRow> = sqlx::query_as(
        "SELECT climate_on, tpms_pressure_fl, tpms_pressure_fr, tpms_pressure_rl, tpms_pressure_rr,
                tpms_last_seen_fl, tpms_last_seen_fr, tpms_last_seen_rl, tpms_last_seen_rr,
                tpms_soft_warning_fl, tpms_soft_warning_fr, tpms_soft_warning_rl, tpms_soft_warning_rr,
                tpms_hard_warning_fl, tpms_hard_warning_fr, tpms_hard_warning_rl, tpms_hard_warning_rr,
                tpms_rcp_front_bar, tpms_rcp_rear_bar, update_status
         FROM vehicle_state WHERE vehicle_id = $1",
    )
    .bind(id)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten();
    let Some(row) = row else {
        return Extra {
            climate_on: None,
            tyres: None,
            tyres_detail: None,
            update_available: false,
        };
    };
    let update_available = row.update_status.as_deref().is_some_and(|status| {
        matches!(
            status,
            "available" | "downloading" | "downloading_wifi_wait" | "scheduled" | "installing"
        )
    });
    Extra {
        climate_on: row.climate_on,
        tyres: row.tyres(),
        tyres_detail: row.tyres_detail(),
        update_available,
    }
}

/// Drives, distance, charges and energy added over the whole history.
pub(super) async fn totals(app: &AppState, id: i64) -> TotalsJson {
    let drives: (i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), SUM(distance_km) FROM drives WHERE vehicle_id = $1 AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_one(&app.inner.db)
    .await
    .unwrap_or((0, None));
    let charges: (i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), SUM(energy_added_kwh) FROM charges WHERE vehicle_id = $1 AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_one(&app.inner.db)
    .await
    .unwrap_or((0, None));
    TotalsJson {
        drives: drives.0,
        distance_km: drives.1.unwrap_or(0.0),
        charges: charges.0,
        energy_added_kwh: charges.1.unwrap_or(0.0),
    }
}

/// Distance, drive count, efficiency and charged energy since the first of the month.
pub(super) async fn month(app: &AppState, id: i64, tz: Tz) -> MonthJson {
    let local = Utc::now().with_timezone(&tz);
    let start = tz
        .with_ymd_and_hms(local.year(), local.month(), 1, 0, 0, 0)
        .earliest()
        .map_or_else(Utc::now, |start| start.with_timezone(&Utc));
    since(app, id, start).await
}

/// Distance, drive count, efficiency, charged energy and cost since `start`.
pub(super) async fn since(app: &AppState, id: i64, start: DateTime<Utc>) -> MonthJson {
    let energy = super::stats::drive_energy_sql("d", "v");
    let drives: Option<(i64, Option<f64>, Option<f64>)> = sqlx::query_as(&format!(
        "SELECT COUNT(*), SUM(d.distance_km), SUM({energy})
         FROM drives d JOIN vehicles v ON v.id = d.vehicle_id
         WHERE d.vehicle_id = $1 AND d.deleted_at IS NULL AND d.start_at >= $2"
    ))
    .bind(id)
    .bind(start)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten();
    let charged: Option<(Option<f64>, Option<f64>)> = sqlx::query_as(
        "SELECT SUM(energy_added_kwh), SUM(cost) FROM charges
         WHERE vehicle_id = $1 AND deleted_at IS NULL AND start_at >= $2",
    )
    .bind(id)
    .bind(start)
    .fetch_optional(&app.inner.db)
    .await
    .ok()
    .flatten();
    let (count, distance, used) = drives.unwrap_or((0, None, None));
    let (added, cost) = charged.unwrap_or((None, None));
    MonthJson {
        distance_km: distance.unwrap_or(0.0),
        drives: count,
        wh_per_km: format::efficiency(used, distance),
        energy_charged_kwh: added.unwrap_or(0.0),
        cost,
    }
}

#[cfg(test)]
mod tests {
    use chrono::{Duration, Utc};

    use super::{NEARBY_POSITIONS_SQL, nearby_tracks};

    #[test]
    fn the_app_schedule_start_is_read_in_the_car_clock_and_only_while_plugged() {
        use super::app_schedule_start;
        use crate::charge_schedule::ChargeWindow;
        use chrono::TimeZone;
        let every_day = ChargeWindow::from_schedule(&tesla_fleet_api::ChargeSchedule {
            days_of_week: Some(127),
            enabled: true,
            start_enabled: true,
            start_time: Some(150),
            ..tesla_fleet_api::ChargeSchedule::default()
        })
        .unwrap();
        // 22:30 UTC on 9 Dec 2026 is 23:30 in Paris: the next 02:30 start is tomorrow's.
        let now = Utc.with_ymd_and_hms(2026, 12, 9, 22, 30, 0).unwrap();
        let paris = chrono_tz::Europe::Paris;
        let windows = [every_day];
        assert_eq!(
            app_schedule_start(
                Some(crate::state::CableStatus::Plugged),
                &windows,
                now,
                paris
            )
            .map(crate::charge_schedule::minute_of_day),
            Some(150)
        );
        for cable in [
            Some(crate::state::CableStatus::Charging),
            Some(crate::state::CableStatus::Unplugged),
            Some(crate::state::CableStatus::Unknown),
            None,
        ] {
            assert_eq!(
                app_schedule_start(cable, &windows, now, paris),
                None,
                "{cable:?}"
            );
        }
        assert_eq!(
            app_schedule_start(Some(crate::state::CableStatus::Plugged), &[], now, paris),
            None
        );
    }

    async fn drive_with_points(
        pool: &sqlx::PgPool,
        vehicle: i64,
        started: chrono::DateTime<Utc>,
        open: bool,
        points: &[(f64, f64)],
    ) -> i64 {
        let end = (!open).then(|| started + Duration::minutes(30));
        let drive: (i64,) = sqlx::query_as(
            "INSERT INTO drives (vehicle_id, start_at, end_at, source)
             VALUES ($1, $2, $3, 'import') RETURNING id",
        )
        .bind(vehicle)
        .bind(started)
        .bind(end)
        .fetch_one(pool)
        .await
        .unwrap();
        for (index, (lat, lon)) in points.iter().enumerate() {
            sqlx::query(
                "INSERT INTO positions (vehicle_id, recorded_at, latitude, longitude, drive_id, source)
                 VALUES ($1, $2, $3, $4, $5, 'import')",
            )
            .bind(vehicle)
            .bind(started + Duration::minutes(i64::try_from(index).unwrap()))
            .bind(lat)
            .bind(lon)
            .bind(drive.0)
            .execute(pool)
            .await
            .unwrap();
        }
        drive.0
    }

    #[tokio::test]
    async fn nearby_tracks_span_months_and_keep_open_drives() {
        let Some(db) = crate::test_util::TestDb::migrated("nearby-tracks").await else {
            return;
        };
        let state = crate::app::test_state(db.pool.clone()).await;
        let vehicle: (i64,) = sqlx::query_as(
            "INSERT INTO vehicles (vin, name) VALUES ('5YJ30000000000077', 'Trace') RETURNING id",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        let now = Utc::now();
        let near = [(0.0100, 0.0100), (0.0110, 0.0110), (0.0120, 0.0120)];
        drive_with_points(&db.pool, vehicle.0, now - Duration::days(70), false, &near).await;
        drive_with_points(&db.pool, vehicle.0, now - Duration::days(3), false, &near).await;
        drive_with_points(&db.pool, vehicle.0, now - Duration::minutes(5), true, &near).await;
        let far = [(2.0, 2.0), (2.1, 2.1), (2.2, 2.2)];
        drive_with_points(&db.pool, vehicle.0, now - Duration::days(2), false, &far).await;
        let tracks = nearby_tracks(&state, vehicle.0, 0.011, 0.011).await;
        assert_eq!(tracks.len(), 3, "{tracks:?}");
        assert!(tracks.iter().all(|track| track.len() >= 2));
        let other = nearby_tracks(&state, vehicle.0 + 1, 0.011, 0.011).await;
        assert_eq!(other.len(), 0);
    }

    #[tokio::test]
    async fn nearby_positions_query_prunes_to_the_months_of_the_window() {
        let Some(db) = crate::test_util::TestDb::migrated("nearby-plan").await else {
            return;
        };
        let now = Utc::now();
        let plan: Vec<(String,)> = sqlx::query_as(&format!("EXPLAIN {NEARBY_POSITIONS_SQL}"))
            .bind(vec![1_i64, 2])
            .bind(now - Duration::days(6))
            .bind(now)
            .bind(0.011_f64)
            .bind(0.011_f64)
            .bind(0.03_f64)
            .bind(0.045_f64)
            .fetch_all(&db.pool)
            .await
            .unwrap();
        let plan: String = plan.into_iter().map(|row| row.0 + "\n").collect();
        assert!(!plan.contains("positions_2012_"), "{plan}");
        assert!(!plan.contains("positions_default"), "{plan}");
        let touched = plan.matches("on positions_20").count();
        assert!(touched <= 6, "{touched} partitions scanned:\n{plan}");
    }
}

#[cfg(test)]
mod plugged_offline_tests {
    use chrono::TimeZone;

    use super::app_schedule_start;
    use crate::charge_schedule::ChargeWindow;
    use crate::state::CableStatus;

    fn every_day() -> ChargeWindow {
        ChargeWindow::from_schedule(&tesla_fleet_api::ChargeSchedule {
            days_of_week: Some(127),
            enabled: true,
            start_enabled: true,
            start_time: Some(120),
            ..tesla_fleet_api::ChargeSchedule::default()
        })
        .unwrap()
    }

    /// 22:46 Paris on 10 Dec 2026.
    fn now() -> chrono::DateTime<chrono::Utc> {
        chrono::Utc
            .with_ymd_and_hms(2026, 12, 10, 21, 46, 0)
            .unwrap()
    }

    #[test]
    fn a_plugged_car_that_is_offline_or_asleep_still_has_its_app_schedule() {
        assert_eq!(
            app_schedule_start(
                Some(CableStatus::Plugged),
                &[every_day()],
                now(),
                chrono_tz::Europe::Paris
            )
            .map(crate::charge_schedule::minute_of_day),
            Some(120)
        );
    }

    #[test]
    fn a_charging_unplugged_or_unknown_cable_gets_no_app_schedule() {
        for cable in [
            Some(CableStatus::Charging),
            Some(CableStatus::Unplugged),
            Some(CableStatus::Unknown),
            None,
        ] {
            assert_eq!(
                app_schedule_start(cable, &[every_day()], now(), chrono_tz::Europe::Paris),
                None,
                "{cable:?}"
            );
        }
    }

    #[test]
    fn the_prod_cable_state_of_an_offline_plugged_car_is_plugged() {
        // activity=offline, charging_state=Stopped, plugged_in=true
        assert_eq!(
            crate::state::cable_status(Some("Stopped"), Some(true)),
            Some(CableStatus::Plugged)
        );
    }
}
