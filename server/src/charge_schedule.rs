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

use chrono::{Datelike, Days, NaiveDateTime, Timelike};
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

/// The usable windows of a `charge_schedule_data` block, at most [`MAX_WINDOWS`].
pub(crate) fn windows_from(data: Option<&ChargeScheduleData>) -> Vec<ChargeWindow> {
    data.map(|data| {
        data.charge_schedules
            .iter()
            .filter_map(ChargeWindow::from_schedule)
            .take(MAX_WINDOWS)
            .collect()
    })
    .unwrap_or_default()
}

/// Minute of the day of the nearest start at or after `now` (the car's local time), looking a
/// full week ahead so a weekly window is found.
pub(crate) fn next_start(windows: &[ChargeWindow], now: NaiveDateTime) -> Option<u16> {
    let minute_now = u16::try_from(now.hour() * 60 + now.minute()).ok()?;
    (0..=7u64)
        .filter_map(|ahead| {
            let day = now.date().checked_add_days(Days::new(ahead))?;
            windows
                .iter()
                .filter(|window| window.applies_on(day.weekday()))
                .map(|window| window.start_minute)
                .filter(|minute| ahead > 0 || *minute >= minute_now)
                .min()
                .map(|minute| (ahead, minute))
        })
        .min()
        .map(|(_, minute)| minute)
}

/// What the poller knows of a car's schedules, and when it last asked.
#[derive(Debug, Default)]
pub(crate) struct ChargeBook {
    windows: Vec<ChargeWindow>,
    checked: Option<Instant>,
}

impl ChargeBook {
    pub(crate) fn windows(&self) -> &[ChargeWindow] {
        &self.windows
    }

    /// A read came back: replace the windows (empty for a car without schedules).
    pub(crate) fn record(&mut self, windows: Vec<ChargeWindow>, at: Instant) {
        self.windows = windows;
        self.checked = Some(at);
    }

    /// A read was started. Counts as a check even if it fails, so a failing read is not retried
    /// before [`REFRESH`].
    pub(crate) fn checked(&mut self, at: Instant) {
        self.checked = Some(at);
    }

    pub(crate) fn due(&self, now: Instant) -> bool {
        self.until_due(now).is_zero()
    }

    /// Time left before the next read is due; zero when it never ran.
    pub(crate) fn until_due(&self, now: Instant) -> Duration {
        self.checked.map_or(Duration::ZERO, |at| {
            REFRESH.saturating_sub(now.saturating_duration_since(at))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{ChargeBook, ChargeWindow, MAX_WINDOWS, REFRESH, next_start, windows_from};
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
    fn windows_keep_only_usable_schedules_and_stay_bounded() {
        let data = ChargeScheduleData {
            charge_schedules: std::iter::repeat_n(schedule(ALL_DAYS, 120), MAX_WINDOWS + 10)
                .chain([ChargeSchedule {
                    enabled: false,
                    ..schedule(ALL_DAYS, 60)
                }])
                .collect(),
        };
        assert_eq!(windows_from(Some(&data)).len(), MAX_WINDOWS);
        assert_eq!(windows_from(None), Vec::new());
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
        book.checked(now);
        assert!(!book.due(now + REFRESH - Duration::from_secs(1)));
        assert!(book.due(now + REFRESH));
    }

    #[test]
    fn the_book_keeps_what_the_last_read_returned() {
        let mut book = ChargeBook::default();
        assert_eq!(book.windows(), []);
        book.record(vec![window(ALL_DAYS, 120)], Instant::now());
        assert_eq!(book.windows(), [window(ALL_DAYS, 120)]);
        // A car without schedules empties it.
        book.record(Vec::new(), Instant::now());
        assert_eq!(book.windows(), []);
    }
}
