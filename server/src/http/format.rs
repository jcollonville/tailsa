// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Helpers shared by the JSON API and the CSV exports: the display zone, the
//! charge schedule, efficiency and place names. Nothing here writes sentences;
//! the web app formats numbers and dates in the user's language.

use chrono_tz::Tz;

use crate::app::AppState;

/// Configured display zone for one vehicle, with the global setting as fallback.
pub(crate) async fn zone(app: &AppState, vehicle_id: Option<i64>) -> Tz {
    let name = crate::settings::text_or(
        &app.inner.db,
        vehicle_id,
        "TESLA_TIMEZONE",
        &app.inner.config.timezone,
    )
    .await;
    name.parse().unwrap_or(chrono_tz::UTC)
}

pub(crate) fn hours_to_seconds(hours: f64) -> i64 {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "clamped to a week before the cast"
    )]
    let seconds = (hours * 3600.0).round().clamp(0.0, 604_800.0) as i64;
    seconds
}

/// Watt-hours per kilometre from energy and distance.
pub(crate) fn efficiency(energy_kwh: Option<f64>, distance_km: Option<f64>) -> Option<f64> {
    match (energy_kwh, distance_km) {
        (Some(energy), Some(distance)) if distance > 0.05 && energy > 0.0 => {
            Some(energy * 1000.0 / distance)
        }
        _ => None,
    }
}

/// Charge schedule set in the car, in its local clock. A time is `None` when the
/// mode is set without one. Tailsa words it.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct Schedule {
    /// Scheduled departure is on.
    pub departure: bool,
    /// Minutes after midnight of the departure.
    pub departure_minute: Option<u16>,
    /// Scheduled charging start is on.
    pub charge: bool,
    pub charge_minute: Option<u16>,
    /// Off-peak charging is on.
    pub off_peak: bool,
    /// Minutes after midnight when off-peak hours end.
    pub off_peak_end_minute: Option<u16>,
    /// The car is waiting on its cable: plugged in and not charging. Read from the cable state,
    /// so it holds when the displayed status is « offline » or « asleep ».
    #[serde(default)]
    pub plugged_idle: bool,
    /// Next planned charge start, RFC 3339 with the offset of the car's timezone. `charge_minute`
    /// stays for compatibility.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charge_at: Option<String>,
    /// IANA timezone of the car's clock, used to read `charge_at` as a local day and time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charge_zone: Option<String>,
}

/// The schedule the car reports, `None` when nothing is scheduled.
pub(crate) fn schedule(
    mode: Option<&str>,
    start_minute: Option<i32>,
    departure_minute: Option<i32>,
    off_peak: Option<bool>,
    off_peak_end_minute: Option<i32>,
) -> Option<Schedule> {
    let mode = mode.and_then(crate::state::normalize_charging_mode);
    let mut out = Schedule::default();
    if mode != Some("Off") {
        if mode == Some("DepartBy") {
            out.departure = true;
            out.departure_minute = clock_minute(departure_minute);
        } else if mode == Some("StartAt") || (mode.is_none() && start_minute.is_some()) {
            out.charge_minute = clock_minute(start_minute);
            out.charge = out.charge_minute.is_some() || mode == Some("StartAt");
        }
    }
    if off_peak == Some(true) {
        out.off_peak = true;
        out.off_peak_end_minute = clock_minute(off_peak_end_minute);
    }
    (out.departure || out.charge || out.off_peak).then_some(out)
}

/// Adds the next start of the app's charge schedules (see [`crate::charge_schedule`]) when the
/// legacy fields do not already say a charge is scheduled.
pub(crate) fn with_next_start(base: Option<Schedule>, next_start: Option<u16>) -> Option<Schedule> {
    let Some(minute) = next_start else {
        return base;
    };
    let mut out = base.unwrap_or_default();
    // A legacy « StartAt » without a time says a charge is scheduled but not when: the app
    // schedules give the time. A legacy time still wins.
    if out.charge_minute.is_none() {
        out.charge = true;
        out.charge_minute = Some(minute);
    }
    Some(out)
}

fn clock_minute(minutes: Option<i32>) -> Option<u16> {
    let minutes = minutes?;
    if !(0..=1_440).contains(&minutes) {
        return None;
    }
    u16::try_from(minutes % 1_440).ok()
}

/// A place as a short name and an optional detail line.
#[derive(Clone, Default)]
pub(crate) struct Place {
    pub name: String,
    pub detail: Option<String>,
    /// The name is a geofence's (Home, Work…), not an address.
    pub geofence: bool,
}

/// French and English street types, and their usual abbreviation. French ones lead
/// the name (`Rue du Port`), English ones end it (`Harbour Street`).
const LEADING_STREET_TYPES: [(&str, &str); 14] = [
    ("rue", "R."),
    ("avenue", "Av."),
    ("boulevard", "Bd"),
    ("place", "Pl."),
    ("chemin", "Ch."),
    ("impasse", "Imp."),
    ("allée", "All."),
    ("route", "Rte"),
    ("quai", "Q."),
    ("square", "Sq."),
    ("faubourg", "Fg"),
    ("résidence", "Rés."),
    ("lotissement", "Lot."),
    ("cours", "Crs"),
];
const TRAILING_STREET_TYPES: [(&str, &str); 5] = [
    ("street", "St"),
    ("road", "Rd"),
    ("avenue", "Ave"),
    ("lane", "Ln"),
    ("boulevard", "Blvd"),
];

fn abbreviate_street(name: &str) -> String {
    let mut words: Vec<String> = name.split_whitespace().map(str::to_owned).collect();
    if let Some(first) = words.first_mut() {
        let lower = first.to_lowercase();
        if let Some((_, short)) = LEADING_STREET_TYPES.iter().find(|(long, _)| *long == lower) {
            (*short).clone_into(first);
            return words.join(" ");
        }
    }
    if words.len() > 1
        && let Some(last) = words.last_mut()
    {
        let lower = last.to_lowercase();
        if let Some((_, short)) = TRAILING_STREET_TYPES
            .iter()
            .find(|(long, _)| *long == lower)
        {
            (*short).clone_into(last);
        }
    }
    words.join(" ")
}

fn is_street(part: &str) -> bool {
    let first = part.split_whitespace().next().unwrap_or("").to_lowercase();
    let last = part.split_whitespace().last().unwrap_or("").to_lowercase();
    LEADING_STREET_TYPES.iter().any(|(long, _)| *long == first)
        || TRAILING_STREET_TYPES.iter().any(|(long, _)| *long == last)
}

impl Place {
    /// One short line for the car card: the geofence name, or the abbreviated street and
    /// the town (`R. des Lilas, Boves`).
    pub(crate) fn short(&self) -> String {
        if self.geofence {
            return self.name.clone();
        }
        let street = abbreviate_street(&self.name);
        let town = self.detail.as_deref().and_then(|detail| {
            detail
                .split(',')
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .find(|part| {
                    !part.chars().any(|ch| ch.is_ascii_digit())
                        && !is_street(part)
                        && *part != self.name
                })
        });
        match town {
            Some(town) => format!("{street}, {town}"),
            None => street,
        }
    }
}

const HOUSE_SUFFIXES: [&str; 3] = ["quater", "bis", "ter"];

fn boundary(rest: &str) -> bool {
    rest.is_empty() || rest.starts_with([' ', '-', '/'])
}

fn starts_with_ignore_ascii(text: &str, word: &str) -> bool {
    let mut chars = text.chars();
    for expected in word.chars() {
        match chars.next() {
            Some(ch) if ch.eq_ignore_ascii_case(&expected) => {}
            _ => return false,
        }
    }
    true
}

/// Bytes of an optional `bis` / `ter` / `quater` or a single letter.
fn eat_suffix(rest: &str) -> usize {
    let spaced = usize::from(rest.starts_with(' '));
    let tail = &rest[spaced..];
    for word in HOUSE_SUFFIXES {
        if starts_with_ignore_ascii(tail, word) {
            let end = spaced + word.len();
            if boundary(&rest[end..]) {
                return end;
            }
        }
    }
    if let Some(ch) = tail.chars().next()
        && ch.is_ascii_alphabetic()
        && boundary(&tail[ch.len_utf8()..])
    {
        return spaced + ch.len_utf8();
    }
    0
}

/// End index of one house-number token (`12`, `12 bis`, `12a`).
fn eat_house_token(text: &str) -> Option<usize> {
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    Some(digits + eat_suffix(&text[digits..]))
}

fn is_house_number(part: &str) -> bool {
    let text = part.trim();
    let Some(end) = eat_house_token(text) else {
        return false;
    };
    if end == text.len() {
        return true;
    }
    let rest = &text[end..];
    let Some(sep) = rest.chars().next() else {
        return true;
    };
    if sep != '-' && sep != '/' {
        return false;
    }
    let mut after = sep.len_utf8();
    if rest[after..].starts_with(' ') {
        after += 1;
    }
    matches!(eat_house_token(&rest[after..]), Some(len) if after + len == rest.len())
}

fn address_parts(address: &str) -> Vec<&str> {
    address
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect()
}

/// `12, rue Example` becomes `12 rue Example`. A bare number stays its own segment.
fn join_house_numbers(parts: &[&str]) -> Vec<String> {
    let mut joined = Vec::new();
    let mut index = 0;
    while index < parts.len() {
        if let Some(next) = parts.get(index + 1)
            && is_house_number(parts[index])
            && !is_house_number(next)
        {
            joined.push(format!("{} {next}", parts[index]));
            index += 2;
        } else {
            joined.push(parts[index].to_owned());
            index += 1;
        }
    }
    joined
}

fn format_address(address: &str) -> String {
    join_house_numbers(&address_parts(address)).join(", ")
}

/// Title skips a leading house number. The detail keeps that number on the street.
fn label_address(address: &str) -> Option<Place> {
    let parts = address_parts(address);
    if parts.is_empty() {
        return None;
    }
    let joined = join_house_numbers(&parts);
    let leading_number =
        is_house_number(parts[0]) && parts.get(1).is_some_and(|next| !is_house_number(next));
    let name = if leading_number {
        parts[1].to_owned()
    } else {
        joined[0].clone()
    };
    let detail = if joined[0] == name {
        let tail = joined[1..].join(", ");
        (!tail.is_empty()).then_some(tail)
    } else {
        Some(joined.join(", "))
    };
    Some(Place {
        name,
        detail,
        geofence: false,
    })
}

impl Place {
    /// Geofence names win. Otherwise the title is the street: a leading house
    /// number (`12, rue Example`) is not used alone. With no street, the next
    /// segment (place name, locality) stays the title.
    pub(crate) fn from(address: Option<&str>, geofence: Option<&str>) -> Option<Self> {
        let address = address.map(str::trim).filter(|text| !text.is_empty());
        let geofence = geofence.map(str::trim).filter(|text| !text.is_empty());
        match (geofence, address) {
            (Some(fence), Some(address)) if fence != address => Some(Self {
                name: fence.to_owned(),
                detail: Some(format_address(address)),
                geofence: true,
            }),
            (Some(fence), _) => Some(Self {
                name: fence.to_owned(),
                detail: None,
                geofence: true,
            }),
            (None, Some(address)) => label_address(address),
            (None, None) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Place, Schedule, schedule};

    #[test]
    fn short_places_keep_the_geofence_or_abbreviate_the_street_and_add_the_town() {
        let fence = Place::from(Some("12, Rue des Lilas, Boves, France"), Some("Home")).unwrap();
        assert_eq!(fence.short(), "Home");
        let street = Place::from(
            Some(
                "Rue des Déportés Résistants, Boves, Amiens, Somme, Hauts-de-France, 80440, France",
            ),
            None,
        )
        .unwrap();
        assert_eq!(street.short(), "R. des Déportés Résistants, Boves");
        let numbered = Place::from(Some("200, Avenue du Parc, Lyon, France"), None).unwrap();
        assert_eq!(numbered.short(), "Av. du Parc, Lyon");
        let english = Place::from(Some("10, Harbour Street, Bristol, England"), None).unwrap();
        assert_eq!(english.short(), "Harbour St, Bristol");
        let poi = Place::from(
            Some("E.Leclerc Drive, 200, Rue du Phare, Boves, Amiens"),
            None,
        )
        .unwrap();
        assert_eq!(poi.short(), "E.Leclerc Drive, Boves");
    }

    #[test]
    fn schedule_uses_the_car_clock_and_hides_when_off() {
        let charge_at = |minute| Schedule {
            charge: true,
            charge_minute: Some(minute),
            ..Schedule::default()
        };
        assert_eq!(
            schedule(Some("StartAt"), Some(1320), None, None, None),
            Some(charge_at(1320))
        );
        assert_eq!(
            schedule(None, Some(1320), None, Some(false), None),
            Some(charge_at(1320))
        );
        assert_eq!(
            schedule(Some("Off"), Some(1320), Some(420), Some(false), Some(360)),
            None
        );
        assert_eq!(
            schedule(
                Some("DepartBy"),
                Some(1320),
                Some(450),
                Some(true),
                Some(360)
            ),
            Some(Schedule {
                departure: true,
                departure_minute: Some(450),
                off_peak: true,
                off_peak_end_minute: Some(360),
                ..Schedule::default()
            })
        );
        assert_eq!(
            schedule(Some("Off"), None, None, Some(true), None),
            Some(Schedule {
                off_peak: true,
                ..Schedule::default()
            })
        );
        assert_eq!(schedule(None, None, None, None, None), None);
        assert_eq!(
            schedule(Some("StartAt"), Some(1440), None, None, None),
            Some(charge_at(0))
        );
    }

    #[test]
    fn a_start_from_the_app_schedules_fills_the_charge_the_legacy_fields_leave_off() {
        use super::with_next_start;
        let charge_at = |minute| Schedule {
            charge: true,
            charge_minute: Some(minute),
            ..Schedule::default()
        };
        // Legacy mode Off: nothing from the legacy fields, the app schedule shows.
        assert_eq!(
            with_next_start(schedule(Some("Off"), None, None, None, None), Some(120)),
            Some(charge_at(120))
        );
        assert_eq!(with_next_start(None, Some(120)), Some(charge_at(120)));
        // Legacy StartAt wins: the car says it, the app list is not consulted.
        assert_eq!(
            with_next_start(
                schedule(Some("StartAt"), Some(1320), None, None, None),
                Some(120)
            ),
            Some(charge_at(1320))
        );
        // Departure and off-peak stay; the charge is added.
        assert_eq!(
            with_next_start(
                schedule(Some("DepartBy"), None, Some(450), Some(true), Some(360)),
                Some(120)
            ),
            Some(Schedule {
                departure: true,
                departure_minute: Some(450),
                off_peak: true,
                off_peak_end_minute: Some(360),
                charge: true,
                charge_minute: Some(120),
                ..Schedule::default()
            })
        );
        // No app start: the legacy answer is unchanged.
        assert_eq!(with_next_start(None, None), None);
        assert_eq!(
            with_next_start(schedule(Some("StartAt"), Some(60), None, None, None), None),
            Some(charge_at(60))
        );
    }

    #[test]
    fn place_titles_use_the_street_not_a_bare_house_number() {
        let numbered = Place::from(Some("12, rue Example, Localité"), None).unwrap();
        assert_eq!(numbered.name, "rue Example");
        assert_eq!(numbered.detail.as_deref(), Some("12 rue Example, Localité"));
        let suffixed = Place::from(Some("12 bis, rue Example"), None).unwrap();
        assert_eq!(suffixed.name, "rue Example");
        assert_eq!(suffixed.detail.as_deref(), Some("12 bis rue Example"));

        let street = Place::from(Some("rue Example, Localité"), None).unwrap();
        assert_eq!(street.name, "rue Example");
        assert_eq!(street.detail.as_deref(), Some("Localité"));

        let number_only = Place::from(Some("12"), None).unwrap();
        assert_eq!(number_only.name, "12");
        assert_eq!(number_only.detail, None);

        let locality = Place::from(Some("12, Localité"), None).unwrap();
        assert_eq!(locality.name, "Localité");
        assert_eq!(locality.detail.as_deref(), Some("12 Localité"));

        let no_street = Place::from(Some("Localité, Région"), None).unwrap();
        assert_eq!(no_street.name, "Localité");
        assert_eq!(no_street.detail.as_deref(), Some("Région"));

        let named = Place::from(Some("Café Example, 12, rue Example, Localité"), None).unwrap();
        assert_eq!(named.name, "Café Example");
        assert_eq!(named.detail.as_deref(), Some("12 rue Example, Localité"));

        let fenced = Place::from(Some("12, rue Example, Localité"), Some("Maison")).unwrap();
        assert_eq!(fenced.name, "Maison");
        assert_eq!(fenced.detail.as_deref(), Some("12 rue Example, Localité"));
    }

    #[test]
    fn places_prefer_the_geofence_name() {
        let place = Place::from(Some("8 allée des Tilleuls, Valbrume"), Some("Maison")).unwrap();
        assert_eq!(place.name, "Maison");
        assert_eq!(
            place.detail.as_deref(),
            Some("8 allée des Tilleuls, Valbrume")
        );
        let place = Place::from(Some("8 allée des Tilleuls, Valbrume"), None).unwrap();
        assert_eq!(place.name, "8 allée des Tilleuls");
        assert_eq!(place.detail.as_deref(), Some("Valbrume"));
        assert!(Place::from(Some(" "), None).is_none());
    }
}

#[cfg(test)]
mod prod_schedule_tests {
    use super::{Schedule, schedule, with_next_start};

    /// Prod 22:46: legacy mode StartAt with no start time; the app schedules carry the start.
    #[test]
    fn a_legacy_start_at_without_a_time_takes_the_start_of_the_app_schedules() {
        let base = schedule(Some("StartAt"), None, None, Some(false), None);
        assert_eq!(
            base,
            Some(Schedule {
                charge: true,
                charge_minute: None,
                ..Schedule::default()
            })
        );
        assert_eq!(
            with_next_start(base, Some(120)),
            Some(Schedule {
                charge: true,
                charge_minute: Some(120),
                ..Schedule::default()
            })
        );
    }

    #[test]
    fn a_legacy_start_time_still_wins_over_the_app_schedules() {
        let base = schedule(Some("StartAt"), Some(1320), None, None, None);
        assert_eq!(
            with_next_start(base, Some(120)).and_then(|s| s.charge_minute),
            Some(1320)
        );
    }
}

/// Marks the schedule with the cable state. No schedule and no waiting cable stays `None`.
pub(crate) fn with_cable(schedule: Option<Schedule>, plugged_idle: bool) -> Option<Schedule> {
    match (schedule, plugged_idle) {
        (None, false) => None,
        (schedule, plugged_idle) => Some(Schedule {
            plugged_idle,
            ..schedule.unwrap_or_default()
        }),
    }
}

/// Adds the instant of the next planned charge start.
///
/// When the shown `charge_minute` comes from the app windows (`app_start`), that start keeps its
/// day. Otherwise a legacy start time repeats every day: its next occurrence from `now_local`.
pub(crate) fn with_charge_at(
    schedule: Option<Schedule>,
    now_local: Option<chrono::NaiveDateTime>,
    app_start: Option<chrono::NaiveDateTime>,
    legacy_minute: Option<u16>,
    zone: chrono_tz::Tz,
) -> Option<Schedule> {
    use chrono::TimeZone;
    let mut out = schedule?;
    let Some(minute) = out.charge_minute.filter(|_| out.charge) else {
        return Some(out);
    };
    let start = match app_start {
        Some(app)
            if legacy_minute != Some(minute)
                && crate::charge_schedule::minute_of_day(app) == minute =>
        {
            Some(app)
        }
        _ => now_local.and_then(|now| crate::charge_schedule::next_clock_local(minute, now)),
    };
    let Some(start) = start else {
        return Some(out);
    };
    // A local time skipped by the spring change starts at the end of the gap; a repeated
    // autumn time is the first occurrence.
    let zoned = match zone.from_local_datetime(&start) {
        chrono::LocalResult::Single(at) => Some(at),
        chrono::LocalResult::Ambiguous(first, _) => Some(first),
        chrono::LocalResult::None => (1..=180).find_map(|m| {
            let later = start.checked_add_signed(chrono::TimeDelta::minutes(m))?;
            zone.from_local_datetime(&later).earliest()
        }),
    };
    if let Some(at) = zoned {
        out.charge_at = Some(at.to_rfc3339());
        out.charge_zone = Some(zone.name().to_owned());
    }
    Some(out)
}
