// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Process entry points for `serve`, `import-teslamate`, `repair-drive-ends`,
//! `rebuild-drive`, `rebuild-charge`, `recompute-drive`, `repair-drive-starts`,
//! `prune-empty-positions`, `fill-drive-temps`, `fill-drive-elevation`, `fetch-dem`, `register-partner`, and `healthcheck`.

use std::time::Duration;

use clap::{Parser, Subcommand};
use tracing_subscriber::EnvFilter;

use crate::app;
use crate::config::Config;
use crate::error::AppError;
use crate::import;

/// Runs the command selected on the command line.
///
/// # Errors
///
/// Returns an error when configuration, the database, or a request fails.
/// The message does not include tokens, the client secret, or the private key.
pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let cli = Cli::parse();
    let logs = crate::logs::LogBuffer::new(400);
    init_tracing(logs.clone());
    match cli.command.unwrap_or(Command::Serve) {
        Command::Serve => app::serve(logs).await?,
        Command::ImportTeslaMate { source, batch_size } => {
            let dest = Config::database_url()?;
            let stats = import::import_url(&dest, &source, batch_size).await?;
            println!(
                "imported cars={} addresses={} geofences={} drives={} charges={} charge_samples={} positions={}",
                stats.cars,
                stats.addresses,
                stats.geofences,
                stats.drives,
                stats.charges,
                stats.charge_samples,
                stats.positions
            );
        }
        Command::RepairDriveEnds { apply } => {
            let url = Config::database_url()?;
            let report = crate::persist::repair_drive_ends_at(&url, apply).await?;
            print!("{}", crate::persist::format_drive_end_repair(&report));
        }
        Command::RebuildDrive {
            vehicle_id,
            from,
            to,
            apply,
        } => rebuild_drive(vehicle_id, from, to, apply).await?,
        Command::RebuildCharge {
            vehicle_id,
            from,
            to,
            apply,
        } => rebuild_charge(vehicle_id, from, to, apply).await?,
        Command::RecomputeDrive {
            drive_id,
            flip_telemetry_power,
            apply,
        } => recompute_drive(drive_id, flip_telemetry_power, apply).await?,
        Command::RepairDriveStarts { apply } => repair_drive_starts(apply).await?,
        Command::PruneEmptyPositions { apply } => prune_empty_positions(apply).await?,
        Command::FillDriveTemps { apply, batch } => fill_drive_temps(apply, batch).await?,
        Command::FillDriveElevation {
            apply,
            batch,
            only_missing_gain,
        } => fill_drive_elevation(apply, batch, only_missing_gain).await?,
        Command::FetchDem {
            tiles,
            bbox,
            from_drives,
        } => fetch_dem(tiles, bbox, from_drives).await?,
        Command::RegisterPartner => {
            let config = crate::app::configure(false).await?;
            crate::partner::register(&config).await?;
            println!(
                "registered domain={}",
                crate::partner::partner_domain(&config.domain)?
            );
        }
        Command::Healthcheck { url } => healthcheck(&url).await?,
        Command::NotifyTest => {
            let config = crate::app::configure(false).await?;
            if config.notify.url.is_none() {
                return Err(AppError::message("NOTIFY_URL is not set").into());
            }
            let sender = crate::notify::Sender::new(config.notify.clone())?;
            sender
                .send(
                    0,
                    "tesla-logger",
                    &crate::notify::Notice {
                        kind: crate::notify::Kind::ChargeComplete,
                        title: "tesla-logger : test".to_owned(),
                        message: "Les notifications fonctionnent.".to_owned(),
                    },
                )
                .await?;
            println!("notification sent");
        }
    }
    Ok(())
}

#[derive(Parser)]
#[command(
    name = "tesla-logger",
    version,
    about = "Self-hosted archive of Tesla drives, charges, and vehicle state"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run the HTTP server, Fleet API poller, and optional telemetry and MQTT tasks.
    Serve,
    /// Import cars, drives, positions, charges, addresses, and geofences from TeslaMate.
    #[command(name = "import-teslamate", visible_alias = "import-tesla-mate")]
    ImportTeslaMate {
        /// Read-only TeslaMate Postgres URL.
        #[arg(long, env = "TESLAMATE_DATABASE_URL")]
        source: String,
        /// Rows per batch for every table except positions.
        /// Positions are read 5000 rows at a time.
        #[arg(long, default_value_t = 1000)]
        batch_size: i64,
    },
    /// Recompute closed-drive ends from the last exact 0 km/h sample.
    ///
    /// Prints a dry-run unless `--apply` is set. Never run by `serve`.
    #[command(name = "repair-drive-ends")]
    RepairDriveEnds {
        /// Write the new ends. Without this flag the command only prints the plan.
        #[arg(long)]
        apply: bool,
    },
    /// Rebuild one drive from positions left without a drive by a discard.
    ///
    /// Prints a dry-run unless `--apply` is set. Refuses a window that overlaps
    /// an existing drive. Never run by `serve`.
    #[command(name = "rebuild-drive")]
    RebuildDrive {
        /// `vehicles.id` of the car.
        #[arg(long)]
        vehicle_id: i64,
        /// Window start, RFC 3339 (for example `2026-01-01T10:00:00Z`).
        #[arg(long)]
        from: chrono::DateTime<chrono::Utc>,
        /// Window end, RFC 3339. At most 24 hours after `--from`.
        #[arg(long)]
        to: chrono::DateTime<chrono::Utc>,
        /// Write the drive. Without this flag the command only prints the plan.
        #[arg(long)]
        apply: bool,
    },
    /// Merge the live charges that start in a window into one charge.
    ///
    /// Prints a dry-run unless `--apply` is set. Refuses an open charge, a pause
    /// longer than the charge resume grace, or a drive in between. The merged
    /// rows are soft-deleted. Never run by `serve`.
    #[command(name = "rebuild-charge")]
    RebuildCharge {
        /// `vehicles.id` of the car.
        #[arg(long)]
        vehicle_id: i64,
        /// Window start, RFC 3339 (for example `2026-01-01T10:00:00Z`).
        #[arg(long)]
        from: chrono::DateTime<chrono::Utc>,
        /// Window end, RFC 3339. At most 24 hours after `--from`.
        #[arg(long)]
        to: chrono::DateTime<chrono::Utc>,
        /// Write the merge. Without this flag the command only prints the plan.
        #[arg(long)]
        apply: bool,
    },
    /// Recompute the summary of one closed drive (energy, power, ranges).
    ///
    /// Prints a dry-run unless `--apply` is set; the dry-run runs in a read-only
    /// transaction. Refuses an open or deleted drive. Never run by `serve`.
    #[command(name = "recompute-drive")]
    RecomputeDrive {
        /// `drives.id` of the closed drive.
        #[arg(long)]
        drive_id: i64,
        /// Negate telemetry `power_kw` stored with the inverted pack-current sign.
        /// Only applied while those points still integrate to net regeneration.
        #[arg(long)]
        flip_telemetry_power: bool,
        /// Write the drive. Without this flag the command only prints the plan.
        #[arg(long)]
        apply: bool,
    },
    /// Re-derive the start place of closed drives that have no start geofence
    /// and no start address.
    ///
    /// A drive that opened on wake before its first `Location` starts at the
    /// parked fix when it lies within 1 km of the drive's first fix. Prints a
    /// dry-run unless `--apply` is set; the dry-run runs in a read-only
    /// transaction. Never run by `serve`.
    RepairDriveStarts {
        /// Write the starts and request their addresses. Without this flag the
        /// command only prints the plan.
        #[arg(long)]
        apply: bool,
    },
    /// Delete unattached `positions` rows that have no coordinates.
    ///
    /// Prints a dry-run unless `--apply` is set; the dry-run runs in a read-only
    /// transaction. Rows attached to a drive or a charge are never deleted.
    /// Never run by `serve`.
    #[command(name = "prune-empty-positions")]
    PruneEmptyPositions {
        /// Delete the rows. Without this flag the command only prints the counts.
        #[arg(long)]
        apply: bool,
    },
    /// Fill missing temperature averages of closed drives from their points.
    ///
    /// Prints a dry-run unless `--apply` is set; the dry-run runs in a read-only
    /// transaction. Only drives whose points carry a temperature get one; an
    /// existing average is never replaced. Batches of `--batch` drives, each in
    /// its own transaction with a 5 s lock timeout. Never run by `serve`.
    #[command(name = "fill-drive-temps")]
    FillDriveTemps {
        /// Write the averages. Without this flag the command only prints the counts.
        #[arg(long)]
        apply: bool,
        /// Drives per transaction (1 to 5000).
        #[arg(long, default_value_t = 200)]
        batch: i64,
    },
    /// Fill missing altitudes from local HGT tiles, then missing drive gain/loss.
    ///
    /// Prints a dry-run unless `--apply` is set. Existing `elevation_m` values
    /// and existing gain/loss are never replaced. Tiles are never downloaded.
    /// Batches of `--batch`, each write transaction with a 5 s lock timeout.
    /// `--only-missing-gain` limits both the position fill and the gain/loss
    /// update to closed, not-deleted drives whose gain and loss are both still empty.
    #[command(name = "fill-drive-elevation")]
    FillDriveElevation {
        /// Write the values. Without this flag the command only prints the counts.
        #[arg(long)]
        apply: bool,
        /// Rows per transaction (1 to 5000).
        #[arg(long, default_value_t = 200)]
        batch: i64,
        /// Only fill points (and then gain/loss) on drives that still have no dénivelé.
        #[arg(long)]
        only_missing_gain: bool,
    },
    /// Download SRTM-style HGT tiles into `TESLA_DEM_DIR` (default `data/dem`).
    ///
    /// Pass tile names (`N10E020`), or `--bbox LAT_MIN,LON_MIN,LAT_MAX,LON_MAX`.
    /// `--from-drives` only prints the tiles that cover existing drives; it
    /// never downloads. Tiles come from the public AWS Terrain Tiles bucket
    /// and are checked (3601² or 1201² × 2 bytes) before being stored.
    #[command(name = "fetch-dem")]
    FetchDem {
        /// Tile names such as N10E020.
        tiles: Vec<String>,
        /// Inclusive bounding box: lat_min,lon_min,lat_max,lon_max.
        #[arg(long)]
        bbox: Option<String>,
        /// List tiles covering drive positions. Never downloads.
        #[arg(long)]
        from_drives: bool,
    },
    /// Register `TESLA_DOMAIN` with Tesla (`POST /api/1/partner_accounts`).
    ///
    /// The public key must already be reachable at
    /// `https://<domain>/.well-known/appspecific/com.tesla.3p.public-key.pem`.
    #[command(name = "register-partner")]
    RegisterPartner,
    /// GET a URL and exit 0 when the status is successful.
    Healthcheck {
        /// URL to request. Defaults to the local health endpoint.
        #[arg(long, default_value = "http://127.0.0.1:4000/healthz")]
        url: String,
    },
    /// Send a test notification to NOTIFY_URL.
    #[command(name = "notify-test")]
    NotifyTest,
}

async fn rebuild_drive(
    vehicle_id: i64,
    from: chrono::DateTime<chrono::Utc>,
    to: chrono::DateTime<chrono::Utc>,
    apply: bool,
) -> Result<(), AppError> {
    let url = Config::database_url()?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let (report, jobs) = crate::persist::rebuild_drive(&pool, vehicle_id, from, to, apply).await?;
    print!("{}", crate::persist::format_drive_rebuild(&report));
    if !jobs.is_empty() {
        // Addresses are best effort: the drive is already committed.
        match geocoder(&pool).await {
            Ok(geocoder) => {
                crate::persist::settle_addresses(&pool, &geocoder, jobs).await;
                println!("addresses=requested");
            }
            Err(_) => println!("addresses=skipped"),
        }
    }
    pool.close().await;
    Ok(())
}

async fn rebuild_charge(
    vehicle_id: i64,
    from: chrono::DateTime<chrono::Utc>,
    to: chrono::DateTime<chrono::Utc>,
    apply: bool,
) -> Result<(), AppError> {
    let url = Config::database_url()?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let (report, jobs) = crate::persist::rebuild_charge(&pool, vehicle_id, from, to, apply).await?;
    print!("{}", crate::persist::format_charge_rebuild(&report));
    if !jobs.is_empty() {
        // Addresses are best effort: the merge is already committed.
        match geocoder(&pool).await {
            Ok(geocoder) => {
                crate::persist::settle_addresses(&pool, &geocoder, jobs).await;
                println!("addresses=requested");
            }
            Err(_) => println!("addresses=skipped"),
        }
    }
    pool.close().await;
    Ok(())
}

async fn recompute_drive(drive_id: i64, flip: bool, apply: bool) -> Result<(), AppError> {
    let url = Config::database_url()?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let report = crate::persist::recompute_drive(&pool, drive_id, flip, apply).await?;
    print!("{}", crate::persist::format_drive_recompute(&report));
    pool.close().await;
    Ok(())
}

async fn repair_drive_starts(apply: bool) -> Result<(), AppError> {
    let url = Config::database_url()?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let (report, jobs) = crate::persist::repair_drive_starts(&pool, apply).await?;
    print!("{}", crate::persist::format_drive_start_repair(&report));
    if !jobs.is_empty() {
        // Addresses are best effort: the starts are already committed.
        match geocoder(&pool).await {
            Ok(geocoder) => {
                crate::persist::settle_addresses(&pool, &geocoder, jobs).await;
                println!("addresses=requested");
            }
            Err(_) => println!("addresses=skipped"),
        }
    }
    pool.close().await;
    Ok(())
}

async fn prune_empty_positions(apply: bool) -> Result<(), AppError> {
    let url = Config::database_url()?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let report = crate::persist::prune_empty_positions(&pool, apply).await?;
    print!("{}", crate::persist::format_empty_position_prune(&report));
    pool.close().await;
    Ok(())
}

async fn fill_drive_temps(apply: bool, batch: i64) -> Result<(), AppError> {
    let url = Config::database_url()?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let report = crate::temps::fill_drive_averages(&pool, apply, batch).await?;
    print!("{}", crate::temps::format_drive_temp_fill(&report));
    pool.close().await;
    Ok(())
}

async fn geocoder(pool: &sqlx::PgPool) -> Result<crate::geocode::Geocoder, AppError> {
    let boot = std::sync::Arc::new(crate::app::configure(false).await?);
    let runtime =
        crate::settings::RuntimeConfig::load(pool.clone(), std::sync::Arc::clone(&boot)).await?;
    crate::geocode::Geocoder::from_runtime(runtime.subscribe(), &boot)
}

fn init_tracing(logs: crate::logs::LogBuffer) {
    use tracing_subscriber::Layer;
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    let fmt_filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| default_filter());
    let fmt_layer = tracing_subscriber::fmt::layer()
        .with_target(false)
        .with_filter(fmt_filter);
    let capture = crate::logs::CaptureLayer::new(logs).with_filter(default_filter());
    let _ = tracing_subscriber::registry()
        .with(fmt_layer)
        .with(capture)
        .try_init();
}

fn default_filter() -> EnvFilter {
    EnvFilter::new("info,sqlx=warn,hyper=warn,h2=warn,rumqttc=warn,reqwest=warn")
}

async fn fill_drive_elevation(
    apply: bool,
    batch: i64,
    only_missing_gain: bool,
) -> Result<(), AppError> {
    let url = Config::database_url()?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let dem = crate::dem::Dem::new(Config::dem_dir());
    let report =
        crate::elevation::fill_elevations(&pool, &dem, apply, batch, only_missing_gain).await?;
    print!("{}", crate::elevation::format_elevation_fill(&report));
    pool.close().await;
    Ok(())
}

async fn fetch_dem(
    tiles: Vec<String>,
    bbox: Option<String>,
    from_drives: bool,
) -> Result<(), AppError> {
    let dir = Config::dem_dir();
    if from_drives {
        let url = Config::database_url()?;
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(2)
            .connect(&url)
            .await?;
        let names = crate::elevation::tiles_from_drives(&pool).await?;
        pool.close().await;
        print!("{}", crate::dem::format_tile_list(&names));
        eprintln!("tiles={} (dry-run, not downloaded)", names.len());
        return Ok(());
    }
    let mut ids = std::collections::BTreeSet::new();
    for name in &tiles {
        let Some(id) = crate::dem::TileId::parse(name) else {
            return Err(AppError::message(format!("invalid DEM tile name: {name}")));
        };
        ids.insert(id);
    }
    if let Some(bbox) = bbox {
        let parts: Vec<_> = bbox.split(',').map(str::trim).collect();
        if parts.len() != 4 {
            return Err(AppError::message(
                "bbox must be LAT_MIN,LON_MIN,LAT_MAX,LON_MAX",
            ));
        }
        let parsed: Result<Vec<f64>, _> = parts.iter().map(|p| p.parse()).collect();
        let Ok(values) = parsed else {
            return Err(AppError::message("bbox values must be numbers"));
        };
        let Some(box_tiles) = crate::dem::tiles_in_bbox(values[0], values[1], values[2], values[3])
        else {
            return Err(AppError::message("bbox is empty or out of range"));
        };
        ids.extend(box_tiles);
    }
    if ids.is_empty() {
        return Err(AppError::message(
            "pass tile names, --bbox, or --from-drives",
        ));
    }
    let base = Config::dem_base_url();
    let mut fetched = 0u64;
    for id in &ids {
        crate::dem::fetch_tile(&dir, &base, *id).await?;
        fetched = fetched.saturating_add(1);
        println!("{}", id.name());
    }
    eprintln!("fetched={fetched} dir={}", dir.display());
    Ok(())
}

async fn healthcheck(url: &str) -> Result<(), AppError> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|_| AppError::message("healthcheck client failed"))?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| AppError::message("healthcheck request failed"))?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(AppError::message(format!(
            "healthcheck status {}",
            response.status()
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::{Cli, Command};
    use clap::Parser;

    #[test]
    fn fill_drive_temps_defaults_to_a_dry_run_in_batches_of_200() {
        let cli = Cli::try_parse_from(["tesla-logger", "fill-drive-temps"]).unwrap();
        let Some(Command::FillDriveTemps { apply, batch }) = cli.command else {
            panic!("fill-drive-temps parsed as a different command");
        };
        assert!(!apply);
        assert_eq!(batch, 200);
        let cli = Cli::try_parse_from([
            "tesla-logger",
            "fill-drive-temps",
            "--apply",
            "--batch",
            "50",
        ])
        .unwrap();
        let Some(Command::FillDriveTemps { apply, batch }) = cli.command else {
            panic!("fill-drive-temps parsed as a different command");
        };
        assert!(apply);
        assert_eq!(batch, 50);
    }

    #[test]
    fn import_accepts_the_readme_name_and_the_clap_alias() {
        for name in ["import-teslamate", "import-tesla-mate"] {
            let cli = Cli::try_parse_from([
                "tesla-logger",
                name,
                "--source",
                "postgres://localhost/teslamate",
            ])
            .unwrap_or_else(|err| panic!("{name}: {err}"));
            match cli.command.unwrap() {
                Command::ImportTeslaMate { source, batch_size } => {
                    assert_eq!(source, "postgres://localhost/teslamate");
                    assert_eq!(batch_size, 1000);
                }
                Command::Serve
                | Command::Healthcheck { .. }
                | Command::NotifyTest
                | Command::RepairDriveEnds { .. }
                | Command::RebuildDrive { .. }
                | Command::RebuildCharge { .. }
                | Command::RecomputeDrive { .. }
                | Command::RepairDriveStarts { .. }
                | Command::PruneEmptyPositions { .. }
                | Command::FillDriveTemps { .. }
                | Command::FillDriveElevation { .. }
                | Command::FetchDem { .. }
                | Command::RegisterPartner => {
                    panic!("{name} parsed as a different command");
                }
            }
        }
    }

    #[test]
    fn repair_drive_starts_defaults_to_a_dry_run() {
        for (args, expected) in [
            (&["tesla-logger", "repair-drive-starts"][..], false),
            (
                &["tesla-logger", "repair-drive-starts", "--apply"][..],
                true,
            ),
        ] {
            let cli = Cli::try_parse_from(args).unwrap();
            let Some(Command::RepairDriveStarts { apply }) = cli.command else {
                panic!("{args:?} parsed as a different command");
            };
            assert_eq!(apply, expected);
        }
    }

    #[test]
    fn repair_drive_ends_defaults_to_a_dry_run() {
        let dry = Cli::try_parse_from(["tesla-logger", "repair-drive-ends"]).unwrap();
        match dry.command.unwrap() {
            Command::RepairDriveEnds { apply } => assert!(!apply),
            Command::Serve
            | Command::ImportTeslaMate { .. }
            | Command::NotifyTest
            | Command::Healthcheck { .. }
            | Command::RebuildDrive { .. }
            | Command::RebuildCharge { .. }
            | Command::RecomputeDrive { .. }
            | Command::RepairDriveStarts { .. }
            | Command::PruneEmptyPositions { .. }
            | Command::FillDriveTemps { .. }
            | Command::FillDriveElevation { .. }
            | Command::FetchDem { .. }
            | Command::RegisterPartner => {
                panic!("dry-run parsed as a different command");
            }
        }
        let write = Cli::try_parse_from(["tesla-logger", "repair-drive-ends", "--apply"]).unwrap();
        match write.command.unwrap() {
            Command::RepairDriveEnds { apply } => assert!(apply),
            Command::Serve
            | Command::ImportTeslaMate { .. }
            | Command::NotifyTest
            | Command::Healthcheck { .. }
            | Command::RebuildDrive { .. }
            | Command::RebuildCharge { .. }
            | Command::RecomputeDrive { .. }
            | Command::RepairDriveStarts { .. }
            | Command::PruneEmptyPositions { .. }
            | Command::FillDriveTemps { .. }
            | Command::FillDriveElevation { .. }
            | Command::FetchDem { .. }
            | Command::RegisterPartner => {
                panic!("apply parsed as a different command");
            }
        }
    }

    #[test]
    fn rebuild_drive_defaults_to_a_dry_run() {
        let cli = Cli::try_parse_from([
            "tesla-logger",
            "rebuild-drive",
            "--vehicle-id",
            "7",
            "--from",
            "2026-01-01T10:00:00Z",
            "--to",
            "2026-01-01T10:15:00Z",
        ])
        .unwrap();
        match cli.command {
            Some(Command::RebuildDrive {
                vehicle_id,
                from,
                to,
                apply,
            }) => {
                assert_eq!(vehicle_id, 7);
                assert_eq!((to - from).num_minutes(), 15);
                assert!(!apply);
            }
            _ => panic!("parsed as a different command"),
        }
        assert!(
            Cli::try_parse_from(["tesla-logger", "rebuild-drive", "--vehicle-id", "7"]).is_err(),
            "the window is required"
        );
    }

    #[test]
    fn rebuild_charge_defaults_to_a_dry_run() {
        let cli = Cli::try_parse_from([
            "tesla-logger",
            "rebuild-charge",
            "--vehicle-id",
            "7",
            "--from",
            "2026-11-27T01:25:00Z",
            "--to",
            "2026-11-27T03:50:00Z",
        ])
        .unwrap();
        match cli.command {
            Some(Command::RebuildCharge {
                vehicle_id, apply, ..
            }) => {
                assert_eq!(vehicle_id, 7);
                assert!(!apply);
            }
            _ => panic!("parsed as a different command"),
        }
    }

    #[test]
    fn recompute_drive_defaults_to_a_dry_run_without_a_sign_flip() {
        let cli =
            Cli::try_parse_from(["tesla-logger", "recompute-drive", "--drive-id", "42"]).unwrap();
        match cli.command {
            Some(Command::RecomputeDrive {
                drive_id,
                flip_telemetry_power,
                apply,
            }) => {
                assert_eq!(drive_id, 42);
                assert!(!flip_telemetry_power);
                assert!(!apply);
            }
            _ => panic!("parsed as a different command"),
        }
    }

    #[test]
    fn prune_empty_positions_defaults_to_a_dry_run() {
        let dry = Cli::try_parse_from(["tesla-logger", "prune-empty-positions"]).unwrap();
        match dry.command {
            Some(Command::PruneEmptyPositions { apply }) => assert!(!apply),
            _ => panic!("dry-run parsed as a different command"),
        }
        let write =
            Cli::try_parse_from(["tesla-logger", "prune-empty-positions", "--apply"]).unwrap();
        match write.command {
            Some(Command::PruneEmptyPositions { apply }) => assert!(apply),
            _ => panic!("apply parsed as a different command"),
        }
    }

    #[test]
    fn register_partner_is_a_command() {
        let cli = Cli::try_parse_from(["tesla-logger", "register-partner"]).unwrap();
        assert!(matches!(cli.command, Some(Command::RegisterPartner)));
    }

    #[test]
    fn fill_drive_elevation_defaults_to_a_dry_run_in_batches_of_200() {
        let cli = Cli::try_parse_from(["tesla-logger", "fill-drive-elevation"]).unwrap();
        let Some(Command::FillDriveElevation {
            apply,
            batch,
            only_missing_gain,
        }) = cli.command
        else {
            panic!("fill-drive-elevation parsed as a different command");
        };
        assert!(!apply);
        assert_eq!(batch, 200);
        assert!(!only_missing_gain);
        let cli = Cli::try_parse_from([
            "tesla-logger",
            "fill-drive-elevation",
            "--apply",
            "--batch",
            "50",
            "--only-missing-gain",
        ])
        .unwrap();
        let Some(Command::FillDriveElevation {
            apply,
            batch,
            only_missing_gain,
        }) = cli.command
        else {
            panic!("fill-drive-elevation parsed as a different command");
        };
        assert!(apply);
        assert_eq!(batch, 50);
        assert!(only_missing_gain);
    }

    #[test]
    fn fetch_dem_parses_tiles_bbox_and_from_drives() {
        let cli = Cli::try_parse_from(["tesla-logger", "fetch-dem", "N10E020", "S33W071"]).unwrap();
        let Some(Command::FetchDem {
            tiles,
            bbox,
            from_drives,
        }) = cli.command
        else {
            panic!("fetch-dem parsed as a different command");
        };
        assert_eq!(tiles, ["N10E020", "S33W071"]);
        assert!(bbox.is_none());
        assert!(!from_drives);
        let cli = Cli::try_parse_from([
            "tesla-logger",
            "fetch-dem",
            "--bbox",
            "10,20,11,21",
            "--from-drives",
        ])
        .unwrap();
        let Some(Command::FetchDem {
            tiles,
            bbox,
            from_drives,
        }) = cli.command
        else {
            panic!("fetch-dem flags parsed as a different command");
        };
        assert_eq!(tiles, Vec::<String>::new());
        assert_eq!(bbox.as_deref(), Some("10,20,11,21"));
        assert!(from_drives);
    }
}
