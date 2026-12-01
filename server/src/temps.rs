// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Last cabin and outside temperatures seen for a vehicle, held for a short time.
//!
//! Fleet Telemetry publishes `InsideTemp` and `OutsideTemp` on change (or on the
//! resend interval), not with every `Location`. A drive point that does not carry a
//! temperature takes the latest reading from a poll or a telemetry message, if
//! it is at most [`MAX_AGE`] older. Otherwise the point stays without one: an old
//! value must not pass for a measurement. Nothing here calls the car.

use chrono::{DateTime, TimeDelta, Utc};

use crate::state::Observation;

/// Longest gap over which a reading still stands for the car's temperature.
///
/// The subscription resends both temperatures every two minutes, so a value older
/// than three minutes means the car stopped sending them.
pub(crate) const MAX_AGE: TimeDelta = TimeDelta::seconds(180);

/// Plausible cabin and outside temperatures, in °C.
const PLAUSIBLE: std::ops::RangeInclusive<f64> = -60.0..=90.0;

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct RecentTemps {
    inside: Option<Reading>,
    outside: Option<Reading>,
}

#[derive(Clone, Copy, Debug)]
struct Reading {
    celsius: f64,
    at: DateTime<Utc>,
}

impl RecentTemps {
    /// Keeps the temperatures `obs` carries, unless a newer reading is already held.
    pub(crate) fn remember(&mut self, obs: &Observation) {
        keep(&mut self.inside, obs.inside_temp_c, obs.at);
        keep(&mut self.outside, obs.outside_temp_c, obs.at);
    }

    /// `obs` with its missing temperatures taken from recent readings.
    ///
    /// `None` when there is nothing to fill, so the caller keeps borrowing `obs`.
    pub(crate) fn fill(&self, obs: &Observation) -> Option<Observation> {
        let inside = obs
            .inside_temp_c
            .is_none()
            .then(|| recent(self.inside, obs.at))
            .flatten();
        let outside = obs
            .outside_temp_c
            .is_none()
            .then(|| recent(self.outside, obs.at))
            .flatten();
        if inside.is_none() && outside.is_none() {
            return None;
        }
        Some(Observation {
            inside_temp_c: obs.inside_temp_c.or(inside),
            outside_temp_c: obs.outside_temp_c.or(outside),
            ..obs.clone()
        })
    }
}

fn keep(slot: &mut Option<Reading>, value: Option<f64>, at: DateTime<Utc>) {
    let Some(celsius) = value.filter(|value| PLAUSIBLE.contains(value)) else {
        return;
    };
    if slot.is_none_or(|held| at >= held.at) {
        *slot = Some(Reading { celsius, at });
    }
}

fn recent(slot: Option<Reading>, at: DateTime<Utc>) -> Option<f64> {
    slot.filter(|held| at >= held.at && at - held.at <= MAX_AGE)
        .map(|held| held.celsius)
}

/// Counts for `fill-drive-temps`. No coordinates, VIN or values.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct DriveTempFill {
    pub applied: bool,
    /// Closed drives missing an outside or a cabin average.
    pub missing: i64,
    /// Of those, drives whose points carry the outside temperature.
    pub fillable_outside: i64,
    /// Of those, drives whose points carry the cabin temperature.
    pub fillable_inside: i64,
    /// Drives written (`--apply` only).
    pub updated: i64,
    pub batches: i64,
}

const MISSING_AVERAGE: &str = "d.end_at IS NOT NULL AND d.deleted_at IS NULL
     AND (d.outside_temp_avg_c IS NULL OR d.inside_temp_avg_c IS NULL)";

/// Fills missing temperature averages of closed drives from their points.
///
/// Only empty averages are written, with the same mean as the drive close
/// (every point of the drive). A drive whose points carry no temperature
/// keeps none: nothing is invented. Each batch is its own short transaction
/// with a 5 s lock timeout, so the logger is never held up for long. Without
/// `apply` the counts come from a read-only transaction and nothing changes.
pub(crate) async fn fill_drive_averages(
    pool: &sqlx::PgPool,
    apply: bool,
    batch: i64,
) -> Result<DriveTempFill, crate::error::AppError> {
    let batch = batch.clamp(1, 5_000);
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (missing, fillable_outside, fillable_inside): (i64, i64, i64) = sqlx::query_as(&format!(
        "SELECT count(*),
                    count(*) FILTER (WHERE d.outside_temp_avg_c IS NULL AND EXISTS (
                        SELECT 1 FROM positions p
                        WHERE p.drive_id = d.id AND p.outside_temp_c IS NOT NULL)),
                    count(*) FILTER (WHERE d.inside_temp_avg_c IS NULL AND EXISTS (
                        SELECT 1 FROM positions p
                        WHERE p.drive_id = d.id AND p.inside_temp_c IS NOT NULL))
             FROM drives d WHERE {MISSING_AVERAGE}"
    ))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut report = DriveTempFill {
        applied: apply,
        missing,
        fillable_outside,
        fillable_inside,
        ..DriveTempFill::default()
    };
    if !apply {
        return Ok(report);
    }
    let mut after = 0_i64;
    loop {
        let mut tx = pool.begin().await?;
        sqlx::query("SET LOCAL lock_timeout = '5s'")
            .execute(&mut *tx)
            .await?;
        let ids: Vec<(i64,)> = sqlx::query_as(&format!(
            "SELECT d.id FROM drives d WHERE {MISSING_AVERAGE} AND d.id > $1
             ORDER BY d.id LIMIT $2"
        ))
        .bind(after)
        .bind(batch)
        .fetch_all(&mut *tx)
        .await?;
        let Some(&(last,)) = ids.last() else {
            tx.commit().await?;
            break;
        };
        let ids: Vec<i64> = ids.into_iter().map(|(id,)| id).collect();
        let written = sqlx::query(
            "UPDATE drives d
             SET outside_temp_avg_c = COALESCE(d.outside_temp_avg_c, t.outside),
                 inside_temp_avg_c = COALESCE(d.inside_temp_avg_c, t.inside)
             FROM (
                 SELECT drive_id, avg(outside_temp_c) AS outside, avg(inside_temp_c) AS inside
                 FROM positions WHERE drive_id = ANY($1) GROUP BY drive_id
             ) t
             WHERE d.id = t.drive_id
               AND ((d.outside_temp_avg_c IS NULL AND t.outside IS NOT NULL)
                 OR (d.inside_temp_avg_c IS NULL AND t.inside IS NOT NULL))",
        )
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        report.updated = report
            .updated
            .saturating_add(i64::try_from(written.rows_affected()).unwrap_or(i64::MAX));
        report.batches = report.batches.saturating_add(1);
        after = last;
    }
    Ok(report)
}

/// Plain-text report for `fill-drive-temps`.
pub(crate) fn format_drive_temp_fill(report: &DriveTempFill) -> String {
    let mode = if report.applied { "apply" } else { "dry-run" };
    format!(
        "mode={mode}\nmissing={}\nfillable_outside={}\nfillable_inside={}\nupdated={}\nbatches={}\n",
        report.missing,
        report.fillable_outside,
        report.fillable_inside,
        report.updated,
        report.batches
    )
}

#[cfg(test)]
mod tests {
    use chrono::{DateTime, TimeDelta, Utc};

    use super::RecentTemps;
    use crate::state::{Observation, Presence};

    fn reading(at: DateTime<Utc>, inside: Option<f64>, outside: Option<f64>) -> Observation {
        let mut obs = Observation::at(at, Presence::Online);
        obs.inside_temp_c = inside;
        obs.outside_temp_c = outside;
        obs
    }

    #[test]
    fn a_point_without_temperature_takes_a_reading_up_to_three_minutes_old() {
        let start = Utc::now();
        let mut temps = RecentTemps::default();
        temps.remember(&reading(start, Some(19.0), Some(8.0)));
        let at = |secs| reading(start + TimeDelta::seconds(secs), None, None);
        let filled = temps.fill(&at(180)).expect("filled at the bound");
        assert_eq!(filled.inside_temp_c, Some(19.0));
        assert_eq!(filled.outside_temp_c, Some(8.0));
        assert!(temps.fill(&at(181)).is_none(), "too old: not measured");
    }

    #[test]
    fn a_measured_value_wins_and_each_temperature_is_filled_on_its_own() {
        let start = Utc::now();
        let mut temps = RecentTemps::default();
        temps.remember(&reading(start, Some(19.0), Some(8.0)));
        let later = start + TimeDelta::seconds(30);
        let filled = temps.fill(&reading(later, None, Some(7.5))).unwrap();
        assert_eq!(filled.outside_temp_c, Some(7.5));
        assert_eq!(filled.inside_temp_c, Some(19.0));
        assert!(temps.fill(&reading(later, Some(20.0), Some(7.5))).is_none());
    }

    #[test]
    fn an_older_or_implausible_reading_does_not_replace_a_newer_one() {
        let start = Utc::now();
        let mut temps = RecentTemps::default();
        temps.remember(&reading(start, None, Some(8.0)));
        temps.remember(&reading(start - TimeDelta::seconds(10), None, Some(3.0)));
        temps.remember(&reading(
            start + TimeDelta::seconds(5),
            None,
            Some(f64::NAN),
        ));
        temps.remember(&reading(start + TimeDelta::seconds(5), None, Some(500.0)));
        let filled = temps
            .fill(&reading(start + TimeDelta::seconds(10), None, None))
            .unwrap();
        assert_eq!(filled.outside_temp_c, Some(8.0));
        assert_eq!(filled.inside_temp_c, None);
    }

    #[test]
    fn a_reading_is_never_used_for_an_earlier_point() {
        let start = Utc::now();
        let mut temps = RecentTemps::default();
        temps.remember(&reading(start, Some(19.0), Some(8.0)));
        assert!(
            temps
                .fill(&reading(start - TimeDelta::seconds(1), None, None))
                .is_none()
        );
    }

    #[tokio::test]
    async fn fill_drive_averages_writes_only_missing_measured_averages() {
        let Some(db) = crate::test_util::TestDb::migrated("filltemps").await else {
            return;
        };
        let (vehicle,): (i64,) =
            sqlx::query_as("INSERT INTO vehicles (vin) VALUES ('TEST00000000VIN07') RETURNING id")
                .fetch_one(&db.pool)
                .await
                .unwrap();
        let drive = |end: Option<&str>, outside: Option<f64>| {
            let pool = db.pool.clone();
            let end = end.map(str::to_owned);
            async move {
                let (id,): (i64,) = sqlx::query_as(
                    "INSERT INTO drives (vehicle_id, start_at, end_at, outside_temp_avg_c, source)
                     VALUES ($1, '2026-11-01T10:00:00Z', $2::timestamptz, $3, 'telemetry')
                     RETURNING id",
                )
                .bind(vehicle)
                .bind(end)
                .bind(outside)
                .fetch_one(&pool)
                .await
                .unwrap();
                id
            }
        };
        let closed = Some("2026-11-01T10:30:00Z");
        let measured = drive(closed, None).await;
        let imported = drive(closed, Some(3.0)).await;
        let unmeasured = drive(closed, None).await;
        let open = drive(None, None).await;
        for (minute, drive_id, outside, inside) in [
            (0, measured, Some(6.0), Some(19.0)),
            (1, measured, Some(8.0), None),
            (2, measured, None, Some(21.0)),
            (3, imported, Some(9.0), Some(20.0)),
            (4, unmeasured, None, None),
            (5, open, Some(5.0), Some(18.0)),
        ] {
            sqlx::query(
                "INSERT INTO positions (vehicle_id, recorded_at, drive_id, outside_temp_c,
                                        inside_temp_c, source)
                 VALUES ($1, '2026-11-01T10:00:00Z'::timestamptz + make_interval(mins => $2),
                         $3, $4, $5, 'telemetry')",
            )
            .bind(vehicle)
            .bind(minute)
            .bind(drive_id)
            .bind(outside)
            .bind(inside)
            .execute(&db.pool)
            .await
            .unwrap();
        }
        let averages = || async {
            let rows: Vec<(i64, Option<f64>, Option<f64>)> = sqlx::query_as(
                "SELECT id, outside_temp_avg_c, inside_temp_avg_c FROM drives ORDER BY id",
            )
            .fetch_all(&db.pool)
            .await
            .unwrap();
            rows
        };
        let before = averages().await;
        let dry = super::fill_drive_averages(&db.pool, false, 2)
            .await
            .unwrap();
        assert_eq!(averages().await, before, "a dry run writes nothing");
        // `imported` misses only its cabin average.
        assert_eq!(
            (dry.missing, dry.fillable_outside, dry.fillable_inside),
            (3, 1, 2)
        );
        assert_eq!(dry.updated, 0);
        let applied = super::fill_drive_averages(&db.pool, true, 2).await.unwrap();
        assert_eq!(applied.updated, 2);
        assert_eq!(applied.batches, 2);
        let after = averages().await;
        assert_eq!(after[0], (measured, Some(7.0), Some(20.0)));
        assert_eq!(after[1], (imported, Some(3.0), Some(20.0)), "kept, filled");
        assert_eq!(after[2], (unmeasured, None, None), "nothing invented");
        assert_eq!(
            after[3],
            (open, None, None),
            "an open drive is the logger's"
        );
        let again = super::fill_drive_averages(&db.pool, true, 2).await.unwrap();
        assert_eq!(again.updated, 0, "idempotent");
    }
}
