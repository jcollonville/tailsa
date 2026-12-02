// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Drive altitude summaries and the historical backfill command.
//!
//! Whether a value was measured by the car (`stream`) or estimated from the
//! terrain model (`teslamate`, `telemetry`, `poll`) is derived from
//! `positions.source`. The schema is unchanged.

use crate::dem::Dem;
use crate::error::AppError;
use crate::state::{self, Sample};

/// Origin of the altitudes that exist on a drive.
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ElevationOrigin {
    Measured,
    Estimated,
    Mixed,
}

/// Classify a drive from the sources of the points that carry an altitude.
pub(crate) fn origin_from_sources<'a>(
    sources: impl IntoIterator<Item = &'a str>,
) -> Option<ElevationOrigin> {
    let mut measured = false;
    let mut estimated = false;
    for source in sources {
        match source {
            "stream" => measured = true,
            // teslamate, telemetry, poll, manual, and any future source.
            _ => estimated = true,
        }
    }
    match (measured, estimated) {
        (false, false) => None,
        (true, false) => Some(ElevationOrigin::Measured),
        (false, true) => Some(ElevationOrigin::Estimated),
        (true, true) => Some(ElevationOrigin::Mixed),
    }
}

/// Counts for `fill-drive-elevation`. No coordinates, VIN or values.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct ElevationFill {
    pub applied: bool,
    /// Positions with coordinates and no altitude.
    pub missing_positions: i64,
    /// Of those, positions whose DEM tile is present on disk.
    pub fillable_positions: i64,
    /// Positions written (`--apply` only).
    pub updated_positions: i64,
    /// Closed drives with no gain and no loss.
    pub missing_drives: i64,
    /// Of those, drives whose points already carry an altitude.
    pub fillable_drives: i64,
    /// Drives missing gain/loss that have at least one point still without altitude.
    /// The dry-run prints this as an upper bound after the positions would be filled.
    pub fillable_drives_after_positions: i64,
    /// Drives written (`--apply` only).
    pub updated_drives: i64,
    pub batches: i64,
    /// When set, only closed drives whose gain and loss are both still empty.
    pub only_missing_gain: bool,
}

const MISSING_POSITION: &str = "p.drive_id IS NOT NULL
     AND p.elevation_m IS NULL
     AND p.latitude IS NOT NULL AND p.longitude IS NOT NULL
     AND p.latitude BETWEEN -90 AND 90 AND p.longitude BETWEEN -180 AND 180";

const MISSING_DRIVE: &str = "d.end_at IS NOT NULL AND d.deleted_at IS NULL
     AND d.elevation_gain_m IS NULL AND d.elevation_loss_m IS NULL";

/// Closed, not-deleted drives whose gain and loss are both empty and that
/// still have at least one point to fill. Used by `--only-missing-gain`.
fn drives_missing_gain_with_positions() -> String {
    format!(
        "{MISSING_DRIVE} AND EXISTS (
            SELECT 1 FROM positions p
            WHERE p.drive_id = d.id AND {MISSING_POSITION})"
    )
}

/// `MISSING_POSITION`, optionally restricted to those drives.
fn position_scope(only_missing_gain: bool) -> String {
    if only_missing_gain {
        format!(
            "{MISSING_POSITION} AND p.drive_id IN (SELECT d.id FROM drives d WHERE {})",
            drives_missing_gain_with_positions()
        )
    } else {
        MISSING_POSITION.to_owned()
    }
}

/// Drive-batch predicate for filling positions.
fn position_drive_batch_scope(only_missing_gain: bool) -> String {
    if only_missing_gain {
        drives_missing_gain_with_positions()
    } else {
        format!(
            "EXISTS (
                SELECT 1 FROM positions p
                WHERE p.drive_id = d.id AND {MISSING_POSITION})"
        )
    }
}

pub(crate) async fn fill_elevations(
    pool: &sqlx::PgPool,
    dem: &Dem,
    apply: bool,
    batch: i64,
    only_missing_gain: bool,
) -> Result<ElevationFill, AppError> {
    let batch = batch.clamp(1, 5_000);
    let position_where = position_scope(only_missing_gain);
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (missing_positions,): (i64,) = sqlx::query_as(&format!(
        "SELECT count(*) FROM positions p WHERE {position_where}"
    ))
    .fetch_one(&mut *tx)
    .await?;
    let cells: Vec<(i32, i32)> = sqlx::query_as(&format!(
        "SELECT DISTINCT floor(p.latitude)::integer, floor(p.longitude)::integer
         FROM positions p WHERE {position_where}"
    ))
    .fetch_all(&mut *tx)
    .await?;
    let present: Vec<(i32, i32)> = cells
        .into_iter()
        .filter(|(lat, lon)| {
            i16::try_from(*lat)
                .ok()
                .zip(i16::try_from(*lon).ok())
                .and_then(|(lat, lon)| crate::dem::TileId::from_degrees(lat, lon))
                .is_some_and(|id| dem.has_tile(id))
        })
        .collect();
    let fillable_positions: i64 = if present.is_empty() {
        0
    } else {
        let lats: Vec<i32> = present.iter().map(|c| c.0).collect();
        let lons: Vec<i32> = present.iter().map(|c| c.1).collect();
        sqlx::query_scalar(&format!(
            "SELECT count(*) FROM positions p WHERE {position_where}
               AND (floor(p.latitude)::integer, floor(p.longitude)::integer)
                   IN (SELECT * FROM unnest($1::int[], $2::int[]) AS t(lat, lon))"
        ))
        .bind(&lats)
        .bind(&lons)
        .fetch_one(&mut *tx)
        .await?
    };
    let (missing_drives, fillable_drives, fillable_drives_after_positions): (i64, i64, i64) =
        sqlx::query_as(&format!(
            "SELECT count(*),
                    count(*) FILTER (WHERE EXISTS (
                        SELECT 1 FROM positions p
                        WHERE p.drive_id = d.id AND p.elevation_m IS NOT NULL)),
                    count(*) FILTER (WHERE EXISTS (
                        SELECT 1 FROM positions p
                        WHERE p.drive_id = d.id AND {MISSING_POSITION}))
             FROM drives d WHERE {MISSING_DRIVE}"
        ))
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let mut report = ElevationFill {
        applied: apply,
        missing_positions,
        fillable_positions,
        missing_drives,
        fillable_drives,
        fillable_drives_after_positions,
        only_missing_gain,
        ..ElevationFill::default()
    };
    if !apply {
        return Ok(report);
    }

    let mut after_drive = 0_i64;
    loop {
        let drive_scope = position_drive_batch_scope(only_missing_gain);
        let drive_ids: Vec<i64> = sqlx::query_scalar(&format!(
            "SELECT d.id FROM drives d
             WHERE d.id > $1
               AND {drive_scope}
             ORDER BY d.id
             LIMIT $2"
        ))
        .bind(after_drive)
        .bind(batch)
        .fetch_all(pool)
        .await?;
        let Some(&last_drive) = drive_ids.last() else {
            break;
        };
        let rows: Vec<(i64, chrono::DateTime<chrono::Utc>, f64, f64)> = sqlx::query_as(
            "SELECT p.id, p.recorded_at, p.latitude, p.longitude
             FROM positions p
             WHERE p.drive_id = ANY($1)
               AND p.elevation_m IS NULL
               AND p.latitude IS NOT NULL AND p.longitude IS NOT NULL
               AND p.latitude BETWEEN -90 AND 90 AND p.longitude BETWEEN -180 AND 180",
        )
        .bind(&drive_ids)
        .fetch_all(pool)
        .await?;
        let dem_batch = dem.clone();
        let rows_owned = rows.clone();
        let updates = tokio::task::spawn_blocking(move || {
            rows_owned
                .iter()
                .filter_map(|(id, at, lat, lon)| {
                    dem_batch
                        .lookup(*lat, *lon)
                        .map(|elevation| (*id, *at, elevation))
                })
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|_| AppError::message("DEM lookup was cancelled"))?;
        if !updates.is_empty() {
            let mut tx = pool.begin().await?;
            sqlx::query("SET LOCAL lock_timeout = '5s'")
                .execute(&mut *tx)
                .await?;
            let mut written = 0_u64;
            for (id, at, elevation) in &updates {
                let result = sqlx::query(
                    "UPDATE positions SET elevation_m = $3
                     WHERE id = $1 AND recorded_at = $2 AND elevation_m IS NULL",
                )
                .bind(id)
                .bind(at)
                .bind(elevation)
                .execute(&mut *tx)
                .await?;
                written = written.saturating_add(result.rows_affected());
            }
            tx.commit().await?;
            report.updated_positions = report
                .updated_positions
                .saturating_add(i64::try_from(written).unwrap_or(i64::MAX));
        }
        report.batches = report.batches.saturating_add(1);
        after_drive = last_drive;
    }

    let mut after = 0_i64;
    loop {
        let mut tx = pool.begin().await?;
        sqlx::query("SET LOCAL lock_timeout = '5s'")
            .execute(&mut *tx)
            .await?;
        let ids: Vec<(i64,)> = sqlx::query_as(&format!(
            "SELECT d.id FROM drives d WHERE {MISSING_DRIVE} AND d.id > $1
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
        let mut written = 0_u64;
        for (drive_id,) in &ids {
            let samples: Vec<(Option<f64>,)> = sqlx::query_as(
                "SELECT elevation_m FROM positions
                 WHERE drive_id = $1
                 ORDER BY recorded_at, id",
            )
            .bind(drive_id)
            .fetch_all(&mut *tx)
            .await?;
            let samples: Vec<Sample> = samples
                .into_iter()
                .map(|(elevation_m,)| {
                    let mut obs = crate::state::Observation::at(
                        chrono::Utc::now(),
                        crate::state::Presence::Online,
                    );
                    obs.elevation_m = elevation_m;
                    obs.sample()
                })
                .collect();
            let (gain, loss) = state::elevation_change(&samples);
            let (Some(gain), Some(loss)) = (gain, loss) else {
                continue;
            };
            let result = sqlx::query(
                "UPDATE drives
                 SET elevation_gain_m = $2, elevation_loss_m = $3
                 WHERE id = $1
                   AND elevation_gain_m IS NULL
                   AND elevation_loss_m IS NULL
                   AND end_at IS NOT NULL
                   AND deleted_at IS NULL",
            )
            .bind(drive_id)
            .bind(gain)
            .bind(loss)
            .execute(&mut *tx)
            .await?;
            written = written.saturating_add(result.rows_affected());
        }
        tx.commit().await?;
        report.updated_drives = report
            .updated_drives
            .saturating_add(i64::try_from(written).unwrap_or(i64::MAX));
        report.batches = report.batches.saturating_add(1);
        after = last;
    }
    Ok(report)
}

pub(crate) fn format_elevation_fill(report: &ElevationFill) -> String {
    let mode = if report.applied { "apply" } else { "dry-run" };
    format!(
        "mode={mode}\nonly_missing_gain={}\nmissing_positions={}\nfillable_positions={}\nupdated_positions={}\nmissing_drives={}\nfillable_drives={}\nfillable_drives_after_positions={}\naprès remplissage des positions : jusqu'à {} trajets\nupdated_drives={}\nbatches={}\n",
        report.only_missing_gain,
        report.missing_positions,
        report.fillable_positions,
        report.updated_positions,
        report.missing_drives,
        report.fillable_drives,
        report.fillable_drives_after_positions,
        report.fillable_drives_after_positions,
        report.updated_drives,
        report.batches
    )
}

/// Distinct tiles covering drive positions. Used by `fetch-dem --from-drives`.
pub(crate) async fn tiles_from_drives(
    pool: &sqlx::PgPool,
) -> Result<std::collections::BTreeSet<crate::dem::TileId>, AppError> {
    let rows: Vec<(i32, i32)> = sqlx::query_as(
        "SELECT DISTINCT floor(latitude)::integer, floor(longitude)::integer
         FROM positions
         WHERE drive_id IS NOT NULL
           AND latitude IS NOT NULL AND longitude IS NOT NULL
           AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180",
    )
    .fetch_all(pool)
    .await?;
    let mut tiles = std::collections::BTreeSet::new();
    for (lat_deg, lon_deg) in rows {
        if let Some(id) = i16::try_from(lat_deg)
            .ok()
            .zip(i16::try_from(lon_deg).ok())
            .and_then(|(lat, lon)| crate::dem::TileId::from_degrees(lat, lon))
        {
            tiles.insert(id);
        }
    }
    Ok(tiles)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_mentions_drives_fillable_after_positions() {
        let report = ElevationFill {
            fillable_drives: 0,
            fillable_drives_after_positions: 34,
            ..ElevationFill::default()
        };
        let text = format_elevation_fill(&report);
        assert!(text.contains("fillable_drives=0"));
        assert!(text.contains("fillable_drives_after_positions=34"));
        assert!(text.contains("après remplissage des positions : jusqu'à 34 trajets"));
    }

    #[test]
    fn origin_follows_the_point_source() {
        assert_eq!(origin_from_sources([]), None);
        assert_eq!(
            origin_from_sources(["stream"]),
            Some(ElevationOrigin::Measured)
        );
        assert_eq!(
            origin_from_sources(["telemetry", "telemetry"]),
            Some(ElevationOrigin::Estimated)
        );
        assert_eq!(
            origin_from_sources(["teslamate", "poll"]),
            Some(ElevationOrigin::Estimated)
        );
        assert_eq!(
            origin_from_sources(["stream", "telemetry"]),
            Some(ElevationOrigin::Mixed)
        );
    }

    #[tokio::test]
    async fn fill_writes_only_missing_dem_values_and_keeps_existing_gain() {
        let Some(db) = crate::test_util::TestDb::migrated("fillelev").await else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("fillelev-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let id = crate::dem::TileId::from_coord(10.25, 20.25).unwrap();
        // A tiny generated 1201² plane, not committed.
        let bytes = plane_tile(1201);
        crate::dem::write_atomic(&dir, id, &bytes).unwrap();
        let dem = Dem::new(dir);

        let (vehicle,): (i64,) =
            sqlx::query_as("INSERT INTO vehicles (vin) VALUES ('TEST00000000VIN08') RETURNING id")
                .fetch_one(&db.pool)
                .await
                .unwrap();
        let drive = |gain: Option<f64>, source: &str| {
            let pool = db.pool.clone();
            let source = source.to_owned();
            async move {
                let (id,): (i64,) = sqlx::query_as(
                    "INSERT INTO drives (vehicle_id, start_at, end_at, elevation_gain_m, elevation_loss_m, source)
                     VALUES ($1, '2026-11-01T10:00:00Z', '2026-11-01T10:30:00Z', $2, $3, $4)
                     RETURNING id",
                )
                .bind(vehicle)
                .bind(gain)
                .bind(gain.map(|_| 0.0))
                .bind(source)
                .fetch_one(&pool)
                .await
                .unwrap();
                id
            }
        };
        let needs = drive(None, "telemetry").await;
        let kept = drive(Some(12.0), "stream").await;
        sqlx::query(
            "INSERT INTO positions (vehicle_id, recorded_at, drive_id, latitude, longitude, elevation_m, source)
             VALUES
               ($1, '2026-11-01T10:00:00Z', $2, 10.0, 20.0, NULL, 'telemetry'),
               ($1, '2026-11-01T10:10:00Z', $2, 10.5, 20.5, NULL, 'telemetry'),
               ($1, '2026-11-01T10:00:00Z', $3, 10.0, 20.0, 50, 'stream'),
               ($1, '2026-11-01T10:10:00Z', $3, 10.5, 20.5, 80, 'stream')",
        )
        .bind(vehicle)
        .bind(needs)
        .bind(kept)
        .execute(&db.pool)
        .await
        .unwrap();

        let dry = fill_elevations(&db.pool, &dem, false, 10, false)
            .await
            .unwrap();
        assert_eq!(dry.updated_positions, 0);
        assert_eq!(dry.updated_drives, 0);
        assert_eq!(dry.missing_positions, 2);
        assert_eq!(dry.fillable_positions, 2);
        assert_eq!(dry.missing_drives, 1);
        assert_eq!(dry.fillable_drives, 0);
        assert_eq!(dry.fillable_drives_after_positions, 1);
        let printed = format_elevation_fill(&dry);
        assert!(
            printed.contains("après remplissage des positions : jusqu'à 1 trajets"),
            "{printed}"
        );

        let applied = fill_elevations(&db.pool, &dem, true, 10, false)
            .await
            .unwrap();
        assert_eq!(applied.updated_positions, 2);
        assert_eq!(applied.updated_drives, 1);

        let (nulls,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM positions WHERE drive_id = $1 AND elevation_m IS NULL",
        )
        .bind(needs)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(nulls, 0);
        let (kept_gain,): (Option<f64>,) =
            sqlx::query_as("SELECT elevation_gain_m FROM drives WHERE id = $1")
                .bind(kept)
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert_eq!(kept_gain, Some(12.0), "existing gain is never replaced");
        let (new_gain, new_loss): (Option<f64>, Option<f64>) =
            sqlx::query_as("SELECT elevation_gain_m, elevation_loss_m FROM drives WHERE id = $1")
                .bind(needs)
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert!(
            new_gain.is_some() && new_gain.unwrap() > 0.0,
            "{new_gain:?}"
        );
        assert_eq!(new_loss, Some(0.0));

        let again = fill_elevations(&db.pool, &dem, true, 10, false)
            .await
            .unwrap();
        assert_eq!(again.updated_positions, 0);
        assert_eq!(again.updated_drives, 0);
    }

    #[tokio::test]
    async fn only_missing_gain_fills_empty_drives_and_leaves_others_intact() {
        let Some(db) = crate::test_util::TestDb::migrated("fillelev-only").await else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("fillelev-only-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let id = crate::dem::TileId::from_coord(10.25, 20.25).unwrap();
        crate::dem::write_atomic(&dir, id, &plane_tile(1201)).unwrap();
        let dem = Dem::new(dir);

        let (vehicle,): (i64,) =
            sqlx::query_as("INSERT INTO vehicles (vin) VALUES ('TEST00000000VIN09') RETURNING id")
                .fetch_one(&db.pool)
                .await
                .unwrap();
        let insert_drive = |gain: Option<f64>, source: &str| {
            let pool = db.pool.clone();
            let source = source.to_owned();
            async move {
                let (id,): (i64,) = sqlx::query_as(
                    "INSERT INTO drives (vehicle_id, start_at, end_at, elevation_gain_m, elevation_loss_m, source)
                     VALUES ($1, '2026-11-01T10:00:00Z', '2026-11-01T10:30:00Z', $2, $3, $4)
                     RETURNING id",
                )
                .bind(vehicle)
                .bind(gain)
                .bind(gain.map(|_| 0.0))
                .bind(source)
                .fetch_one(&pool)
                .await
                .unwrap();
                id
            }
        };
        let needs = insert_drive(None, "telemetry").await;
        let kept = insert_drive(Some(12.0), "teslamate").await;
        sqlx::query(
            "INSERT INTO positions (vehicle_id, recorded_at, drive_id, latitude, longitude, elevation_m, source)
             VALUES
               ($1, '2026-11-01T10:00:00Z', $2, 10.0, 20.0, NULL, 'telemetry'),
               ($1, '2026-11-01T10:10:00Z', $2, 10.5, 20.5, NULL, 'telemetry'),
               ($1, '2026-11-01T10:00:00Z', $3, 10.0, 20.0, 50, 'teslamate'),
               ($1, '2026-11-01T10:10:00Z', $3, 10.5, 20.5, NULL, 'teslamate')",
        )
        .bind(vehicle)
        .bind(needs)
        .bind(kept)
        .execute(&db.pool)
        .await
        .unwrap();

        let dry_all = fill_elevations(&db.pool, &dem, false, 10, false)
            .await
            .unwrap();
        assert_eq!(dry_all.missing_positions, 3);
        assert_eq!(dry_all.fillable_positions, 3);
        assert_eq!(dry_all.missing_drives, 1);

        let dry = fill_elevations(&db.pool, &dem, false, 10, true)
            .await
            .unwrap();
        assert_eq!(dry.updated_positions, 0);
        assert_eq!(dry.updated_drives, 0);
        assert_eq!(
            dry.missing_positions, 2,
            "only points on drives missing gain/loss"
        );
        assert_eq!(dry.fillable_positions, 2);
        assert_eq!(dry.missing_drives, 1);
        assert_eq!(dry.fillable_drives, 0);
        assert_eq!(dry.fillable_drives_after_positions, 1);
        assert!(dry.only_missing_gain);

        let applied = fill_elevations(&db.pool, &dem, true, 10, true)
            .await
            .unwrap();
        assert_eq!(applied.updated_positions, 2);
        assert_eq!(applied.updated_drives, 1);

        let (kept_nulls, kept_existing): (i64, Option<f64>) = sqlx::query_as(
            "SELECT
                (SELECT count(*) FROM positions WHERE drive_id = $1 AND elevation_m IS NULL),
                (SELECT elevation_m FROM positions WHERE drive_id = $1 AND elevation_m IS NOT NULL LIMIT 1)",
        )
        .bind(kept)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(
            kept_nulls, 1,
            "a point on a drive that already has gain stays empty"
        );
        assert_eq!(kept_existing, Some(50.0));
        let (kept_gain,): (Option<f64>,) =
            sqlx::query_as("SELECT elevation_gain_m FROM drives WHERE id = $1")
                .bind(kept)
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert_eq!(kept_gain, Some(12.0), "existing gain is never replaced");

        let (need_nulls,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM positions WHERE drive_id = $1 AND elevation_m IS NULL",
        )
        .bind(needs)
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert_eq!(need_nulls, 0);
        let (new_gain, new_loss): (Option<f64>, Option<f64>) =
            sqlx::query_as("SELECT elevation_gain_m, elevation_loss_m FROM drives WHERE id = $1")
                .bind(needs)
                .fetch_one(&db.pool)
                .await
                .unwrap();
        assert!(
            new_gain.is_some() && new_gain.unwrap() > 0.0,
            "{new_gain:?}"
        );
        assert_eq!(new_loss, Some(0.0));
    }

    fn plane_tile(size: usize) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(size * size * 2);
        let steps = i32::try_from(size.saturating_sub(1)).expect("test grid");
        for row in 0..size {
            for col in 0..size {
                let lat_part = steps - i32::try_from(row).expect("row");
                let col = i32::try_from(col).expect("col");
                let value = 100 + (10 * lat_part + 20 * col) / steps;
                bytes.extend_from_slice(&i16::try_from(value).expect("sample").to_be_bytes());
            }
        }
        bytes
    }
}
