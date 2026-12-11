// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Charge schedules of the Tesla app (firmware 2024.26+), reduced to what the overview prints:
//! when the next scheduled charge starts.
//!
//! Tesla ties each schedule to a place. The place is dropped when the response is decoded (see
//! `tesla_fleet_api::ChargeSchedule`), so nothing here can store or log a position. Without it a
//! schedule cannot be matched to where the car is parked: the overview only uses the windows while
//! the car is plugged in, and shows the nearest start of any enabled schedule.
//!
//! The windows live in memory (one small list per car, see [`ChargeBook`]) and are read again
//! after a restart, so no table changes.

use std::time::Duration;

use chrono::{Datelike, Days, NaiveDateTime, NaiveTime, TimeDelta, Timelike};
use tesla_fleet_api::{ChargeSchedule, ChargeScheduleData};
use tokio::time::Instant;

/// Most windows kept per car. The app allows a handful; the bound caps what a reply can make us hold.
pub(crate) const MAX_WINDOWS: usize = 16;

/// How often a plugged-in, awake car is asked for its schedules again. At most six extra
/// `vehicle_data` reads a day for such a car; a car asleep or offline is never woken for it.
pub(crate) const REFRESH: Duration = Duration::from_secs(4 * 3600);

/// Every day-of-week bit Tesla defines: Sunday 1, Monday 2 … Saturday 64.
const WEEK: u8 = 0b111_1111;

/// When an enabled schedule starts charging: the days it applies to and the minute of the day.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ChargeWindow {
    days: u8,
    start_minute: u16,
}

impl ChargeWindow {
    /// `None` unless the schedule is on, has a start, and applies to at least one day.
    pub(crate) fn from_schedule(schedule: &ChargeSchedule) -> Option<Self> {
        if !(schedule.enabled && schedule.start_enabled) {
            return None;
        }
        let start_minute = u16::try_from(schedule.start_time?)
            .ok()
            .filter(|minute| *minute < 1_440)?;
        let days = u8::try_from(schedule.days_of_week? & u32::from(WEEK)).ok()?;
        (days != 0).then_some(Self { days, start_minute })
    }

    fn applies_on(self, day: chrono::Weekday) -> bool {
        self.days & (1 << day.num_days_from_sunday()) != 0
    }
}

/// Counts and usable windows of one `charge_schedule_data` block: what is logged (counts only) and
/// what the overview uses (windows only).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ScheduleRead {
    /// Schedules in the block.
    pub total: usize,
    /// Of those, the ones that are switched on.
    pub enabled: usize,
    /// Start windows, at most [`MAX_WINDOWS`].
    pub windows: Vec<ChargeWindow>,
}

impl ScheduleRead {
    pub(crate) fn from_data(data: &ChargeScheduleData) -> Self {
        Self {
            total: data.charge_schedules.len(),
            enabled: data.charge_schedules.iter().filter(|s| s.enabled).count(),
            windows: data
                .charge_schedules
                .iter()
                .filter_map(ChargeWindow::from_schedule)
                .take(MAX_WINDOWS)
                .collect(),
        }
    }
}

/// What one live read said about the schedules. A response without the block is **not** a car
/// without schedules: it is not a read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ScheduleOutcome {
    Read(ScheduleRead),
    /// The block was absent (or null), or present but undecodable (`unreadable`).
    Missing {
        unreadable: bool,
        /// Names of other top-level blocks that look like schedules (never their content).
        other_blocks: Vec<String>,
    },
}

impl ScheduleOutcome {
    pub(crate) fn from_block(
        data: Option<&ChargeScheduleData>,
        unreadable: bool,
        other_blocks: &[&str],
    ) -> Self {
        data.map_or_else(
            || Self::Missing {
                unreadable,
                other_blocks: other_blocks.iter().map(|name| (*name).to_owned()).collect(),
            },
            |data| Self::Read(ScheduleRead::from_data(data)),
        )
    }
}

/// Minute of the day of the nearest start at or after `now` (the car's local time), looking a
/// full week ahead so a weekly window is found.
#[cfg(test)]
pub(crate) fn next_start(windows: &[ChargeWindow], now: NaiveDateTime) -> Option<u16> {
    next_start_local(windows, now).map(minute_of_day)
}

pub(crate) fn minute_of_day(at: NaiveDateTime) -> u16 {
    u16::try_from(at.hour() * 60 + at.minute()).unwrap_or(0)
}

/// Local date and time of the next start of any window, in the car's clock: today if a start is
/// still ahead (or now), otherwise the next day a window applies to, up to a week.
pub(crate) fn next_start_local(
    windows: &[ChargeWindow],
    now: NaiveDateTime,
) -> Option<NaiveDateTime> {
    let minute_now = minute_of_day(now);
    (0..=7u64)
        .filter_map(|ahead| {
            let day = now.date().checked_add_days(Days::new(ahead))?;
            windows
                .iter()
                .filter(|window| window.applies_on(day.weekday()))
                .map(|window| window.start_minute)
                .filter(|minute| ahead > 0 || *minute >= minute_now)
                .min()
                .and_then(|minute| {
                    day.and_hms_opt(u32::from(minute / 60), u32::from(minute % 60), 0)
                })
        })
        .min()
}

/// Next time the clock shows `minute` in the car's clock: today if not passed, else tomorrow.
pub(crate) fn next_clock_local(minute: u16, now: NaiveDateTime) -> Option<NaiveDateTime> {
    if minute >= 1_440 {
        return None;
    }
    let time = NaiveTime::from_hms_opt(u32::from(minute / 60), u32::from(minute % 60), 0)?;
    let today = now.date().and_time(time);
    if minute >= minute_of_day(now) {
        return Some(today);
    }
    today.checked_add_signed(TimeDelta::days(1))
}

/// First wait before a missing or failed read is tried again; doubled at each further miss, up to
/// [`REFRESH`].
pub(crate) const RETRY: Duration = Duration::from_secs(30 * 60);

/// What the poller knows of a car's schedules, and when it last asked.
#[derive(Debug, Default)]
pub(crate) struct ChargeBook {
    windows: Vec<ChargeWindow>,
    /// A read that really returned the block. Only this starts the [`REFRESH`] period.
    read_at: Option<Instant>,
    /// Not before this instant after a failed or empty-handed read.
    retry_at: Option<Instant>,
    /// Not before this instant after a read was started, whatever came back.
    attempt_until: Option<Instant>,
    misses: u32,
}

impl ChargeBook {
    pub(crate) fn windows(&self) -> &[ChargeWindow] {
        &self.windows
    }

    /// A read returned the block: replace the windows (empty for a car without schedules).
    pub(crate) fn record(&mut self, read: ScheduleRead, at: Instant) {
        self.windows = read.windows;
        self.read_at = Some(at);
        self.retry_at = None;
        self.attempt_until = None;
        self.misses = 0;
    }

    /// A read is about to start. If it fails nothing comes back, so the next try is [`RETRY`]
    /// away, not a whole [`REFRESH`].
    pub(crate) fn attempted(&mut self, at: Instant) {
        self.attempt_until = Some(at + RETRY);
    }

    /// A live read came back without the block. Returns `true` for a new miss (to log it), `false`
    /// when it falls inside the wait of the previous one, e.g. a regular poll a minute later.
    /// The windows already known are kept: they are old, not wrong.
    pub(crate) fn missed(&mut self, at: Instant) -> bool {
        if self.retry_at.is_some_and(|retry| at < retry) {
            return false;
        }
        self.misses = self.misses.saturating_add(1);
        let doublings = self.misses.saturating_sub(1).min(8);
        let wait = RETRY.saturating_mul(1 << doublings).min(REFRESH);
        self.retry_at = Some(at + wait);
        true
    }

    pub(crate) fn due(&self, now: Instant) -> bool {
        self.until_due(now).is_zero()
    }

    /// Time left before the next read is due: zero when it never ran.
    pub(crate) fn until_due(&self, now: Instant) -> Duration {
        let left = |since: Instant, wait: Duration| {
            wait.saturating_sub(now.saturating_duration_since(since))
        };
        let refresh = self.read_at.map_or(Duration::ZERO, |at| left(at, REFRESH));
        let until =
            |at: Option<Instant>| at.map_or(Duration::ZERO, |at| at.saturating_duration_since(now));
        refresh
            .max(until(self.retry_at))
            .max(until(self.attempt_until))
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ChargeBook, ChargeWindow, MAX_WINDOWS, REFRESH, ScheduleOutcome, ScheduleRead, next_start,
    };
    use chrono::NaiveDate;
    use std::time::Duration;
    use tesla_fleet_api::{ChargeSchedule, ChargeScheduleData};
    use tokio::time::Instant;

    const ALL_DAYS: u32 = 127;
    const SUN: u32 = 1;
    const MON: u32 = 2;
    const WED: u32 = 8;
    const THU: u32 = 16;
    const SAT: u32 = 64;

    fn schedule(days: u32, start: i32) -> ChargeSchedule {
        ChargeSchedule {
            id: Some(1_731_000_000),
            days_of_week: Some(days),
            enabled: true,
            start_enabled: true,
            start_time: Some(start),
            ..ChargeSchedule::default()
        }
    }

    fn window(days: u32, start: u16) -> ChargeWindow {
        ChargeWindow::from_schedule(&schedule(days, i32::from(start))).unwrap()
    }

    /// 2026-12-09 is a Wednesday.
    fn wednesday(hour: u32, minute: u32) -> chrono::NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, 9)
            .unwrap()
            .and_hms_opt(hour, minute, 0)
            .unwrap()
    }

    #[test]
    fn only_an_enabled_schedule_with_a_start_and_days_counts() {
        let off = ChargeSchedule {
            enabled: false,
            ..schedule(ALL_DAYS, 120)
        };
        let no_start = ChargeSchedule {
            start_enabled: false,
            ..schedule(ALL_DAYS, 120)
        };
        let no_days = schedule(0, 120);
        let unknown_days = ChargeSchedule {
            days_of_week: None,
            ..schedule(ALL_DAYS, 120)
        };
        let no_time = ChargeSchedule {
            start_time: None,
            ..schedule(ALL_DAYS, 120)
        };
        let past_midnight = schedule(ALL_DAYS, 1_440);
        let negative = schedule(ALL_DAYS, -1);
        for bad in [
            off,
            no_start,
            no_days,
            unknown_days,
            no_time,
            past_midnight,
            negative,
        ] {
            assert_eq!(ChargeWindow::from_schedule(&bad), None, "{bad:?}");
        }
        assert!(ChargeWindow::from_schedule(&schedule(ALL_DAYS, 0)).is_some());
        assert!(ChargeWindow::from_schedule(&schedule(ALL_DAYS, 1_439)).is_some());
    }

    #[test]
    fn unknown_day_bits_are_ignored() {
        let window = window(0b1000_0010 | MON, 60);
        assert_eq!(
            window,
            super::ChargeWindow::from_schedule(&schedule(MON, 60)).unwrap()
        );
    }

    #[test]
    fn a_read_counts_all_enabled_and_usable_schedules_and_stays_bounded() {
        let data = ChargeScheduleData {
            charge_schedules: std::iter::repeat_n(schedule(ALL_DAYS, 120), MAX_WINDOWS + 10)
                .chain([
                    ChargeSchedule {
                        enabled: false,
                        ..schedule(ALL_DAYS, 60)
                    },
                    ChargeSchedule {
                        start_enabled: false,
                        ..schedule(ALL_DAYS, 60)
                    },
                ])
                .collect(),
        };
        let read = ScheduleRead::from_data(&data);
        assert_eq!(read.total, MAX_WINDOWS + 10 + 2);
        assert_eq!(read.enabled, MAX_WINDOWS + 10 + 1);
        assert_eq!(read.windows.len(), MAX_WINDOWS);
        assert_eq!(
            ScheduleRead::from_data(&ChargeScheduleData::default()),
            ScheduleRead::default()
        );
    }

    #[test]
    fn a_missing_block_is_not_a_read_with_no_schedule() {
        let none = ScheduleOutcome::from_block(None, false, &["charge_schedule_state"]);
        assert_eq!(
            none,
            ScheduleOutcome::Missing {
                unreadable: false,
                other_blocks: vec!["charge_schedule_state".to_owned()],
            }
        );
        let broken = ScheduleOutcome::from_block(None, true, &[]);
        assert_eq!(
            broken,
            ScheduleOutcome::Missing {
                unreadable: true,
                other_blocks: Vec::new(),
            }
        );
        let empty = ChargeScheduleData::default();
        assert_eq!(
            ScheduleOutcome::from_block(Some(&empty), false, &[]),
            ScheduleOutcome::Read(ScheduleRead::default())
        );
    }

    #[test]
    fn the_next_start_is_tonight_when_it_has_not_passed() {
        let windows = [window(ALL_DAYS, 120)];
        assert_eq!(next_start(&windows, wednesday(22, 0)), Some(120));
    }

    #[test]
    fn a_start_equal_to_now_still_counts() {
        let windows = [window(WED, 120), window(THU, 300)];
        assert_eq!(next_start(&windows, wednesday(2, 0)), Some(120));
        assert_eq!(next_start(&windows, wednesday(2, 1)), Some(300));
    }

    #[test]
    fn the_nearest_matching_day_wins() {
        // Wednesday 23:00: Saturday 06:00 comes before Monday 01:00.
        let windows = [window(MON, 60), window(SAT, 360)];
        assert_eq!(next_start(&windows, wednesday(23, 0)), Some(360));
    }

    #[test]
    fn a_start_passed_today_waits_for_the_next_matching_day() {
        // Wednesday 03:00, Wednesday-only 02:00 is a week away; Thursday 05:00 is nearer.
        let windows = [window(WED, 120), window(THU, 300)];
        assert_eq!(next_start(&windows, wednesday(3, 0)), Some(300));
        // Alone, it is next Wednesday.
        assert_eq!(next_start(&[window(WED, 120)], wednesday(3, 0)), Some(120));
    }

    #[test]
    fn sunday_is_the_first_bit_and_the_week_wraps() {
        // Saturday 2026-12-12 23:00 -> Sunday 2026-12-13.
        let saturday = NaiveDate::from_ymd_opt(2026, 12, 12)
            .unwrap()
            .and_hms_opt(23, 0, 0)
            .unwrap();
        let windows = [window(SUN, 30), window(MON, 10)];
        assert_eq!(next_start(&windows, saturday), Some(30));
    }

    #[test]
    fn no_window_means_no_start() {
        assert_eq!(next_start(&[], wednesday(0, 0)), None);
    }

    #[test]
    fn the_book_asks_again_after_the_refresh_delay_only() {
        let now = Instant::now();
        let mut book = ChargeBook::default();
        assert!(book.due(now), "never asked");
        book.record(ScheduleRead::default(), now);
        assert!(!book.due(now + REFRESH - Duration::from_secs(1)));
        assert!(book.due(now + REFRESH));
    }

    #[test]
    fn the_book_keeps_what_the_last_read_returned() {
        let mut book = ChargeBook::default();
        assert_eq!(book.windows(), []);
        let one = ScheduleRead {
            total: 1,
            enabled: 1,
            windows: vec![window(ALL_DAYS, 120)],
        };
        book.record(one, Instant::now());
        assert_eq!(book.windows(), [window(ALL_DAYS, 120)]);
        // A car without schedules empties it.
        book.record(ScheduleRead::default(), Instant::now());
        assert_eq!(book.windows(), []);
    }

    #[test]
    fn a_missing_block_is_retried_with_a_bounded_backoff_and_is_never_a_read() {
        let t0 = Instant::now();
        let mut book = ChargeBook::default();
        let step = |secs: u64| t0 + Duration::from_secs(secs);
        // First miss: back in 30 min.
        assert!(book.missed(t0));
        assert!(!book.due(step(1_799)));
        assert!(book.due(step(1_800)));
        // A regular poll inside the window is the same miss, not a new one (no log, no growth).
        assert!(!book.missed(step(600)));
        assert!(!book.due(step(1_799)));
        // Second miss: 1 h, then 2 h, then capped at the refresh delay.
        assert!(book.missed(step(1_800)));
        assert!(!book.due(step(1_800 + 3_599)));
        assert!(book.missed(step(10_000)));
        assert!(book.missed(step(20_000)));
        assert!(book.missed(step(40_000)));
        assert!(!book.due(step(40_000) + REFRESH - Duration::from_secs(1)));
        assert!(book.due(step(40_000) + REFRESH));
        // A read resets everything.
        book.record(ScheduleRead::default(), step(50_000));
        assert!(book.missed(step(50_000) + REFRESH));
        assert!(!book.due(step(50_000) + REFRESH + Duration::from_secs(1_799)));
    }

    #[test]
    fn a_read_that_fails_is_retried_in_half_an_hour_not_after_the_refresh_delay() {
        let t0 = Instant::now();
        let mut book = ChargeBook::default();
        book.attempted(t0);
        assert!(!book.due(t0 + Duration::from_secs(1_799)));
        assert!(book.due(t0 + Duration::from_secs(1_800)));
        assert_eq!(book.windows(), []);
        // Having tried is not having read: `until_due` still counts the attempt window.
        assert_eq!(
            book.until_due(t0 + Duration::from_secs(600)),
            Duration::from_secs(1_200)
        );
    }
}
