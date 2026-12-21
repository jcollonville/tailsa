// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Published vehicle status.
//!
//! Polls and telemetry fold onto the last published frame: a newer reading
//! overrides the fields it carries, and a null never clears a known value.

use chrono::{DateTime, Utc};

use crate::state::Observation;

macro_rules! copy_some {
    ($dest:ident, $src:ident, $($field:ident),+ $(,)?) => {
        $(
            if $src.$field.is_some() {
                $dest.$field.clone_from(&$src.$field);
            }
        )+
    };
}

macro_rules! fill_none {
    ($dest:ident, $src:ident, $($field:ident),+ $(,)?) => {
        $(
            if $dest.$field.is_none() {
                $dest.$field.clone_from(&$src.$field);
            }
        )+
    };
}

/// Fold a `vehicle_data` observation onto the last published status.
///
/// Non-null fields from a poll at or after `current.at` replace the previous
/// value. An older poll only fills gaps. Nulls in the poll do not erase a
/// value that was already published.
pub(crate) fn merge_poll(current: Option<&Observation>, incoming: &Observation) -> Observation {
    let Some(current) = current else {
        return incoming.clone();
    };
    let mut out = current.clone();
    if incoming.at >= current.at {
        copy_present(&mut out, incoming);
        out.at = incoming.at;
        out.presence = incoming.presence;
    } else {
        fill_gaps(&mut out, incoming);
    }
    crate::state::Seen::keep_newest(&mut out, current, incoming);
    keep_freshest_battery(&mut out, current, incoming);
    out
}

/// When the car measured the level of `obs`: its own stamp, else the time of the frame.
fn battery_time(obs: &Observation) -> Option<DateTime<Utc>> {
    (obs.battery_level.is_some() || obs.usable_battery_level.is_some())
        .then(|| obs.battery_at.unwrap_or(obs.at))
}

/// The level measured last wins, whichever frame carries it. A telemetry frame holds the last
/// level the car sent and repeats it on every payload; its frame time says nothing about the level.
fn keep_freshest_battery(out: &mut Observation, current: &Observation, incoming: &Observation) {
    let winner = match (battery_time(current), battery_time(incoming)) {
        (_, None) => return,
        (Some(kept), Some(new)) if new < kept => current,
        _ => incoming,
    };
    if winner.battery_level.is_some() {
        out.battery_level = winner.battery_level;
    }
    if winner.usable_battery_level.is_some() {
        out.usable_battery_level = winner.usable_battery_level;
    }
    out.battery_at = battery_time(winner);
}

/// `obs` with the level the frame already published when that one was measured later, `None`
/// when `obs` is already the freshest. Applied before the state is stored, so the row and the
/// pushed frame agree.
pub(crate) fn with_freshest_battery(
    published: Option<&Observation>,
    obs: &Observation,
) -> Option<Observation> {
    let (published, kept, new) = (published?, battery_time(published?)?, battery_time(obs)?);
    if new >= kept {
        return None;
    }
    let mut out = obs.clone();
    keep_freshest_battery(&mut out, obs, published);
    Some(out)
}

fn copy_present(dest: &mut Observation, src: &Observation) {
    copy_some!(
        dest,
        src,
        shift_state,
        charging_state,
        speed_kmh,
        power_kw,
        odometer_km,
        battery_level,
        usable_battery_level,
        rated_range_km,
        ideal_range_km,
        est_range_km,
        latitude,
        longitude,
        elevation_m,
        heading_deg,
        inside_temp_c,
        outside_temp_c,
        driver_temp_c,
        charge_energy_added_kwh,
        charger_power_kw,
        charger_voltage,
        charger_current,
        fast_charger,
        fast_charger_type,
        charge_limit_soc,
        update_status,
        software_version,
        locked,
        sentry_mode,
        climate_on,
        charge_current_request,
        charge_port_door_open,
        charge_port_latch,
        conn_charge_cable,
        plugged_in,
        time_to_full_charge_h,
        scheduled_charging_start_time,
        scheduled_charging_mode,
        scheduled_departure_time,
        off_peak_charging_enabled,
        off_peak_hours_end_time,
        tpms_pressure_fl,
        tpms_pressure_fr,
        tpms_pressure_rl,
        tpms_pressure_rr,
        tpms_last_seen_fl,
        tpms_last_seen_fr,
        tpms_last_seen_rl,
        tpms_last_seen_rr,
        tpms_soft_warning_fl,
        tpms_soft_warning_fr,
        tpms_soft_warning_rl,
        tpms_soft_warning_rr,
        tpms_hard_warning_fl,
        tpms_hard_warning_fr,
        tpms_hard_warning_rl,
        tpms_hard_warning_rr,
        tpms_rcp_front_bar,
        tpms_rcp_rear_bar,
        df,
        dr,
        pf,
        pr,
        fd_window,
        fp_window,
        rd_window,
        rp_window,
        ft,
        rt,
        is_user_present,
        battery_heater_on,
        is_preconditioning,
        model,
        trim_badging,
        exterior_color,
        wheel_type,
        distance_unit,
        efficiency_kwh_per_km,
    );
}

fn fill_gaps(dest: &mut Observation, src: &Observation) {
    fill_none!(
        dest,
        src,
        shift_state,
        charging_state,
        speed_kmh,
        power_kw,
        odometer_km,
        battery_level,
        usable_battery_level,
        rated_range_km,
        ideal_range_km,
        est_range_km,
        latitude,
        longitude,
        elevation_m,
        heading_deg,
        inside_temp_c,
        outside_temp_c,
        driver_temp_c,
        charge_energy_added_kwh,
        charger_power_kw,
        charger_voltage,
        charger_current,
        fast_charger,
        fast_charger_type,
        charge_limit_soc,
        update_status,
        software_version,
        locked,
        sentry_mode,
        climate_on,
        charge_current_request,
        charge_port_door_open,
        charge_port_latch,
        conn_charge_cable,
        plugged_in,
        time_to_full_charge_h,
        scheduled_charging_start_time,
        scheduled_charging_mode,
        scheduled_departure_time,
        off_peak_charging_enabled,
        off_peak_hours_end_time,
        tpms_pressure_fl,
        tpms_pressure_fr,
        tpms_pressure_rl,
        tpms_pressure_rr,
        tpms_last_seen_fl,
        tpms_last_seen_fr,
        tpms_last_seen_rl,
        tpms_last_seen_rr,
        tpms_soft_warning_fl,
        tpms_soft_warning_fr,
        tpms_soft_warning_rl,
        tpms_soft_warning_rr,
        tpms_hard_warning_fl,
        tpms_hard_warning_fr,
        tpms_hard_warning_rl,
        tpms_hard_warning_rr,
        tpms_rcp_front_bar,
        tpms_rcp_rear_bar,
        df,
        dr,
        pf,
        pr,
        fd_window,
        fp_window,
        rd_window,
        rp_window,
        ft,
        rt,
        is_user_present,
        battery_heater_on,
        is_preconditioning,
        model,
        trim_badging,
        exterior_color,
        wheel_type,
        distance_unit,
        efficiency_kwh_per_km,
    );
}

/// Clock helper for merge tests.
#[cfg(test)]
pub(crate) fn at_secs(seconds: i64) -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::<chrono::Utc>::from_timestamp(1_700_000_000 + seconds, 0).expect("timestamp")
}

#[cfg(test)]
mod tests {
    use super::{at_secs, merge_poll};
    use crate::state::{Observation, Presence};

    fn poll_at(seconds: i64) -> Observation {
        let mut obs = Observation::at(at_secs(seconds), Presence::Online);
        obs.inside_temp_c = Some(21.5);
        obs.outside_temp_c = Some(9.0);
        obs.charge_energy_added_kwh = Some(3.5);
        obs.charge_limit_soc = Some(80.0);
        obs.charging_state = Some("Disconnected".to_owned());
        obs.plugged_in = Some(false);
        obs.latitude = Some(48.1);
        obs.longitude = Some(2.2);
        obs.speed_kmh = Some(0.0);
        obs.power_kw = Some(0.0);
        obs.odometer_km = Some(100.0);
        obs
    }

    #[test]
    fn newer_poll_updates_climate_and_charge() {
        let poll = poll_at(0);
        let mut newer = poll_at(10);
        newer.inside_temp_c = Some(22.0);
        newer.outside_temp_c = Some(8.0);
        newer.charge_energy_added_kwh = Some(4.0);
        newer.charge_limit_soc = Some(90.0);
        newer.charging_state = Some("Charging".to_owned());
        newer.plugged_in = Some(true);
        let merged = merge_poll(Some(&poll), &newer);
        assert_eq!(merged.inside_temp_c, Some(22.0));
        assert_eq!(merged.outside_temp_c, Some(8.0));
        assert_eq!(merged.charge_energy_added_kwh, Some(4.0));
        assert_eq!(merged.charge_limit_soc, Some(90.0));
        assert_eq!(merged.charging_state.as_deref(), Some("Charging"));
        assert_eq!(merged.plugged_in, Some(true));
        assert_eq!(merged.latitude, Some(48.1));
        assert_eq!(merged.speed_kmh, Some(0.0));
    }

    #[test]
    fn a_poll_without_the_tyre_detail_keeps_the_known_one_and_a_newer_one_replaces_it() {
        let mut poll = poll_at(0);
        poll.tpms_soft_warning_fl = Some(true);
        poll.tpms_last_seen_fl = Some(at_secs(-60));
        poll.tpms_rcp_front_bar = Some(2.9);
        let sparse = Observation::at(at_secs(10), Presence::Online);
        let merged = merge_poll(Some(&poll), &sparse);
        assert_eq!(merged.tpms_soft_warning_fl, Some(true));
        assert_eq!(merged.tpms_last_seen_fl, Some(at_secs(-60)));
        assert_eq!(merged.tpms_rcp_front_bar, Some(2.9));
        let mut newer = Observation::at(at_secs(20), Presence::Online);
        newer.tpms_soft_warning_fl = Some(false);
        newer.tpms_last_seen_fl = Some(at_secs(15));
        let merged = merge_poll(Some(&merged), &newer);
        assert_eq!(merged.tpms_soft_warning_fl, Some(false));
        assert_eq!(merged.tpms_last_seen_fl, Some(at_secs(15)));
        assert_eq!(merged.tpms_rcp_front_bar, Some(2.9));
    }

    #[test]
    fn a_newer_frame_repeating_an_older_level_does_not_replace_a_fresher_one() {
        let mut fresh = Observation::at(at_secs(30), Presence::Online);
        fresh.battery_level = Some(74.0);
        fresh.usable_battery_level = Some(73.0);
        fresh.battery_at = Some(at_secs(29));
        // The folded telemetry frame is newer, but its level is the one it measured at 0 s.
        let mut folded = Observation::at(at_secs(40), Presence::Online);
        folded.battery_level = Some(70.0);
        folded.battery_at = Some(at_secs(0));
        folded.speed_kmh = Some(0.0);
        let merged = merge_poll(Some(&fresh), &folded);
        assert_eq!(merged.battery_level, Some(74.0));
        assert_eq!(merged.usable_battery_level, Some(73.0));
        assert_eq!(merged.battery_at, Some(at_secs(29)));
        assert_eq!(merged.speed_kmh, Some(0.0));
        assert_eq!(merged.at, at_secs(40));
    }

    #[test]
    fn a_level_measured_later_replaces_the_published_one_even_from_an_older_frame() {
        let mut current = Observation::at(at_secs(40), Presence::Online);
        current.battery_level = Some(70.0);
        current.battery_at = Some(at_secs(0));
        let mut read = Observation::at(at_secs(30), Presence::Online);
        read.battery_level = Some(74.0);
        read.battery_at = Some(at_secs(29));
        let merged = merge_poll(Some(&current), &read);
        assert_eq!(merged.battery_level, Some(74.0));
        assert_eq!(merged.battery_at, Some(at_secs(29)));
    }

    #[test]
    fn a_level_without_a_time_counts_as_measured_at_the_frame_time() {
        let mut current = Observation::at(at_secs(10), Presence::Online);
        current.battery_level = Some(70.0);
        let mut next = Observation::at(at_secs(20), Presence::Online);
        next.battery_level = Some(69.0);
        let merged = merge_poll(Some(&current), &next);
        assert_eq!(merged.battery_level, Some(69.0));
    }

    #[test]
    fn poll_null_does_not_erase_a_known_temperature() {
        let poll = poll_at(0);
        let mut sparse = Observation::at(at_secs(10), Presence::Online);
        sparse.speed_kmh = Some(5.0);
        let merged = merge_poll(Some(&poll), &sparse);
        assert_eq!(merged.inside_temp_c, Some(21.5));
        assert_eq!(merged.outside_temp_c, Some(9.0));
        assert_eq!(merged.charge_limit_soc, Some(80.0));
        assert_eq!(merged.speed_kmh, Some(5.0));
    }

    #[test]
    fn an_older_reading_of_a_control_does_not_replace_a_newer_one() {
        // Telemetry folded `climate_on = true` at 0 s; a poll at 20 s read it off.
        let mut frame = Observation::at(at_secs(20), Presence::Online);
        frame.climate_on = Some(false);
        frame.seen.climate_on = Some(at_secs(20));
        // The next telemetry payload (30 s) still carries the folded value from 0 s.
        let mut folded = Observation::at(at_secs(30), Presence::Online);
        folded.climate_on = Some(true);
        folded.seen.climate_on = Some(at_secs(0));
        folded.locked = Some(true);
        folded.seen.locked = Some(at_secs(30));
        let merged = merge_poll(Some(&frame), &folded);
        assert_eq!(merged.climate_on, Some(false));
        assert_eq!(merged.seen.climate_on, Some(at_secs(20)));
        assert_eq!(merged.locked, Some(true));
        assert_eq!(merged.seen.locked, Some(at_secs(30)));
    }

    #[test]
    fn a_newer_reading_replaces_an_assumed_value() {
        // A command set `climate_on = true` without a confirmation time.
        let mut frame = Observation::at(at_secs(20), Presence::Online);
        frame.climate_on = Some(true);
        frame.seen.climate_on = Some(at_secs(0));
        let mut poll = Observation::at(at_secs(40), Presence::Online);
        poll.climate_on = Some(false);
        poll.seen.climate_on = Some(at_secs(40));
        let merged = merge_poll(Some(&frame), &poll);
        assert_eq!(merged.climate_on, Some(false));
        assert_eq!(merged.seen.climate_on, Some(at_secs(40)));
    }
}
