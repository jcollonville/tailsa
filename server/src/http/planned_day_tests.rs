//! The next planned charge start as an instant, so the overview can print its day.

use chrono::{NaiveDateTime, TimeZone};
use chrono_tz::Europe::Paris;

use super::format::{Schedule, with_charge_at, with_next_start};
use crate::charge_schedule::{ChargeWindow, next_start_local};

fn window(days: u32, start: i32) -> ChargeWindow {
    ChargeWindow::from_schedule(&tesla_fleet_api::ChargeSchedule {
        days_of_week: Some(days),
        enabled: true,
        start_enabled: true,
        start_time: Some(start),
        ..tesla_fleet_api::ChargeSchedule::default()
    })
    .unwrap()
}

fn local(text: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
}

fn at(text: &str) -> String {
    let naive = local(text);
    Paris
        .from_local_datetime(&naive)
        .single()
        .unwrap()
        .to_rfc3339()
}

const ALL: u32 = 127;
/// Tesla days: Sunday 1, Monday 2, Tuesday 4.
const MONDAY: u32 = 2;

#[test]
fn the_next_app_start_keeps_its_day() {
    // Friday 11 Dec 2026, 06:40: daily 02:00 is tomorrow.
    assert_eq!(
        next_start_local(&[window(ALL, 120)], local("2026-12-11 06:40")),
        Some(local("2026-12-12 02:00"))
    );
    // Before 02:00, it is today.
    assert_eq!(
        next_start_local(&[window(ALL, 120)], local("2026-12-11 01:30")),
        Some(local("2026-12-11 02:00"))
    );
    // Monday only, seen on Friday: the coming Monday.
    assert_eq!(
        next_start_local(&[window(MONDAY, 120)], local("2026-12-11 06:40")),
        Some(local("2026-12-14 02:00"))
    );
    // Monday only, seen on Monday after the start: next Monday, 7 days away.
    assert_eq!(
        next_start_local(&[window(MONDAY, 120)], local("2026-12-14 03:00")),
        Some(local("2026-12-21 02:00"))
    );
}

#[test]
fn around_midnight_the_day_follows_the_car_clock() {
    // 23:50 Paris on Friday: 00:30 is tomorrow (Saturday), 23:55 is still today.
    assert_eq!(
        next_start_local(&[window(ALL, 30)], local("2026-12-11 23:50")),
        Some(local("2026-12-12 00:30"))
    );
    assert_eq!(
        next_start_local(&[window(ALL, 1435)], local("2026-12-11 23:50")),
        Some(local("2026-12-11 23:55"))
    );
}

#[test]
fn the_charge_at_instant_carries_the_paris_offset_across_dst() {
    let daily = [window(ALL, 120)];
    // Winter time: +01:00.
    let winter = with_charge_at(
        with_next_start(None, Some(120)),
        None,
        next_start_local(&daily, local("2026-12-11 06:40")),
        None,
        Paris,
    );
    assert_eq!(
        winter.and_then(|s| s.charge_at).as_deref(),
        Some(at("2026-12-12 02:00").as_str())
    );
    assert!(at("2026-12-12 02:00").ends_with("+01:00"));

    // DST ends Sunday 25 Oct 2026: Saturday 24th 23:00 (+02:00), next daily 02:00 is Sunday
    // 25th, after the switch, so +02:00 (the first of the two 02:00).
    let autumn = next_start_local(&daily, local("2026-10-24 23:00")).unwrap();
    assert_eq!(autumn, local("2026-10-25 02:00"));
    let autumn = with_charge_at(
        with_next_start(None, Some(120)),
        None,
        Some(autumn),
        None,
        Paris,
    );
    assert_eq!(
        autumn.unwrap().charge_at.as_deref(),
        Some("2026-10-25T02:00:00+02:00")
    );

    // DST starts Sunday 28 Mar 2027: 02:00 does not exist, the charge starts at 03:00 (+02:00).
    let spring = next_start_local(&daily, local("2027-03-27 23:00")).unwrap();
    let spring = with_charge_at(
        with_next_start(None, Some(120)),
        None,
        Some(spring),
        None,
        Paris,
    );
    assert_eq!(
        spring.unwrap().charge_at.as_deref(),
        Some("2027-03-28T03:00:00+02:00")
    );

    // Summer time: +02:00.
    let summer = next_start_local(&daily, local("2027-06-10 06:40")).unwrap();
    let summer = with_charge_at(
        with_next_start(None, Some(120)),
        None,
        Some(summer),
        None,
        Paris,
    );
    assert_eq!(
        summer.unwrap().charge_at.as_deref(),
        Some("2027-06-11T02:00:00+02:00")
    );
}

#[test]
fn a_legacy_start_time_gets_its_next_occurrence_and_charge_minute_stays() {
    // Legacy StartAt 22:00, seen Friday 06:40: today 22:00. Seen at 23:00: tomorrow 22:00.
    let base = super::format::schedule(Some("StartAt"), Some(1320), None, None, None);
    let out = with_charge_at(
        with_next_start(base.clone(), None),
        Some(local("2026-12-11 06:40")),
        None,
        Some(1320),
        Paris,
    )
    .unwrap();
    assert_eq!(out.charge_minute, Some(1320));
    assert_eq!(out.charge_at.as_deref(), Some("2026-12-11T22:00:00+01:00"));
    let later = with_charge_at(
        with_next_start(base.clone(), None),
        Some(local("2026-12-11 23:00")),
        None,
        Some(1320),
        Paris,
    )
    .unwrap();
    assert_eq!(
        later.charge_at.as_deref(),
        Some("2026-12-12T22:00:00+01:00")
    );
}

#[test]
fn a_legacy_start_at_without_a_time_takes_the_day_of_the_app_start() {
    // Prod state of PR #160: StartAt, no time, app window daily 02:00, Friday 06:40.
    let base = super::format::schedule(Some("StartAt"), None, None, Some(false), None);
    let app = next_start_local(&[window(ALL, 120)], local("2026-12-11 06:40"));
    let out = with_charge_at(
        with_next_start(base, Some(120)),
        Some(local("2026-12-11 06:40")),
        app,
        None,
        Paris,
    )
    .unwrap();
    assert_eq!(out.charge_minute, Some(120));
    assert_eq!(out.charge_at.as_deref(), Some("2026-12-12T02:00:00+01:00"));
}

#[test]
fn no_charge_minute_means_no_charge_at() {
    let out = with_charge_at(
        Some(Schedule {
            departure: true,
            ..Schedule::default()
        }),
        None,
        None,
        None,
        Paris,
    );
    assert_eq!(out.and_then(|s| s.charge_at), None);
}
