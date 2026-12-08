// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Migration 0023: per-wheel TPMS detail on `vehicle_state`. Additive and nullable only.

use std::borrow::Cow;

use crate::test_util::TestDb;

const VERSION: i64 = 23;
const COLUMNS: [(&str, &str); 14] = [
    ("tpms_last_seen_fl", "timestamp with time zone"),
    ("tpms_last_seen_fr", "timestamp with time zone"),
    ("tpms_last_seen_rl", "timestamp with time zone"),
    ("tpms_last_seen_rr", "timestamp with time zone"),
    ("tpms_soft_warning_fl", "boolean"),
    ("tpms_soft_warning_fr", "boolean"),
    ("tpms_soft_warning_rl", "boolean"),
    ("tpms_soft_warning_rr", "boolean"),
    ("tpms_hard_warning_fl", "boolean"),
    ("tpms_hard_warning_fr", "boolean"),
    ("tpms_hard_warning_rl", "boolean"),
    ("tpms_hard_warning_rr", "boolean"),
    ("tpms_rcp_front_bar", "double precision"),
    ("tpms_rcp_rear_bar", "double precision"),
];

fn before() -> sqlx::migrate::Migrator {
    let mut before = sqlx::migrate!("./migrations");
    before.migrations = Cow::Owned(
        sqlx::migrate!("./migrations")
            .migrations
            .iter()
            .filter(|migration| migration.version < VERSION)
            .cloned()
            .collect(),
    );
    before
}

#[tokio::test]
async fn adds_only_nullable_columns_without_a_default() {
    let Some(db) = TestDb::migrated("tyre_detail_columns").await else {
        return;
    };
    let rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT column_name::text, data_type::text, is_nullable::text, column_default::text
         FROM information_schema.columns
         WHERE table_name = 'vehicle_state' AND column_name LIKE 'tpms\\_%' ORDER BY 1",
    )
    .fetch_all(&db.pool)
    .await
    .unwrap();
    for (name, kind) in COLUMNS {
        let row = rows
            .iter()
            .find(|row| row.0 == name)
            .unwrap_or_else(|| panic!("{name}"));
        assert_eq!(row.1, kind, "{name}");
        assert_eq!(row.2, "YES", "{name}");
        assert_eq!(row.3, None, "{name}");
    }
}

#[tokio::test]
async fn existing_rows_are_kept_and_get_nulls() {
    let Some(db) = TestDb::create("tyre_detail_legacy").await else {
        return;
    };
    let guard = crate::test_util::MIGRATION.lock().await;
    before().run(&db.pool).await.unwrap();
    drop(guard);
    let car: i64 =
        sqlx::query_scalar("INSERT INTO vehicles (vin) VALUES ('TESTVIN0000000043') RETURNING id")
            .fetch_one(&db.pool)
            .await
            .unwrap();
    sqlx::query("INSERT INTO vehicle_state (vehicle_id, activity, tpms_pressure_fl) VALUES ($1, 'online', 2.9)")
        .bind(car)
        .execute(&db.pool)
        .await
        .unwrap();
    let guard = crate::test_util::MIGRATION.lock().await;
    sqlx::migrate!("./migrations").run(&db.pool).await.unwrap();
    drop(guard);
    let (pressure, seen, soft, rcp): (
        Option<f64>,
        Option<chrono::DateTime<chrono::Utc>>,
        Option<bool>,
        Option<f64>,
    ) = sqlx::query_as(
        "SELECT tpms_pressure_fl, tpms_last_seen_fl, tpms_soft_warning_fl, tpms_rcp_front_bar
             FROM vehicle_state WHERE vehicle_id = $1",
    )
    .bind(car)
    .fetch_one(&db.pool)
    .await
    .unwrap();
    assert_eq!((pressure, seen, soft, rcp), (Some(2.9), None, None, None));
}

#[tokio::test]
async fn a_held_lock_makes_the_migration_fail_cleanly_instead_of_waiting() {
    let Some(db) = TestDb::create("tyre_detail_lock").await else {
        return;
    };
    let full = sqlx::migrate!("./migrations");
    let migration = full
        .migrations
        .iter()
        .find(|migration| migration.version == VERSION)
        .unwrap();
    assert!(!migration.no_tx);
    assert!(
        migration
            .sql
            .lines()
            .any(|line| line.trim() == "SET LOCAL lock_timeout = '5s';")
    );
    let guard = crate::test_util::MIGRATION.lock().await;
    before().run(&db.pool).await.unwrap();
    drop(guard);
    // A logger transaction that has read `vehicle_state` and is still open.
    let mut logger = db.pool.begin().await.unwrap();
    sqlx::query("SELECT count(*) FROM vehicle_state")
        .execute(&mut *logger)
        .await
        .unwrap();
    let started = std::time::Instant::now();
    let guard = crate::test_util::MIGRATION.lock().await;
    let failed = full.run(&db.pool).await.unwrap_err();
    drop(guard);
    assert!(failed.to_string().contains("lock timeout"), "{failed}");
    let waited = started.elapsed();
    assert!(waited < std::time::Duration::from_secs(15), "{waited:?}");
    // Nothing half-applied: no column, version 23 not recorded.
    let columns: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.columns
         WHERE table_name = 'vehicle_state' AND column_name LIKE 'tpms\\_last\\_seen%'",
    )
    .fetch_one(&db.pool)
    .await
    .unwrap();
    assert_eq!(columns, 0);
    let recorded: i64 =
        sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations WHERE version = 23")
            .fetch_one(&db.pool)
            .await
            .unwrap();
    assert_eq!(recorded, 0);
    // The session setting did not leak: a later statement can wait as usual.
    let timeout: String = sqlx::query_scalar("SHOW lock_timeout")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    assert_eq!(timeout, "0");
    logger.rollback().await.unwrap();
}

#[tokio::test]
async fn the_rollback_sql_undoes_0023() {
    let Some(db) = TestDb::migrated("tyre_detail_rollback").await else {
        return;
    };
    // The manual rollback in the migration header and the pull request description, verbatim.
    let mut tx = db.pool.begin().await.unwrap();
    for statement in [
        "ALTER TABLE vehicle_state
             DROP COLUMN tpms_last_seen_fl, DROP COLUMN tpms_last_seen_fr,
             DROP COLUMN tpms_last_seen_rl, DROP COLUMN tpms_last_seen_rr,
             DROP COLUMN tpms_soft_warning_fl, DROP COLUMN tpms_soft_warning_fr,
             DROP COLUMN tpms_soft_warning_rl, DROP COLUMN tpms_soft_warning_rr,
             DROP COLUMN tpms_hard_warning_fl, DROP COLUMN tpms_hard_warning_fr,
             DROP COLUMN tpms_hard_warning_rl, DROP COLUMN tpms_hard_warning_rr,
             DROP COLUMN tpms_rcp_front_bar, DROP COLUMN tpms_rcp_rear_bar",
        "DELETE FROM _sqlx_migrations WHERE version = 23",
    ] {
        sqlx::query(statement).execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();
    let guard = crate::test_util::MIGRATION.lock().await;
    sqlx::migrate!("./migrations").run(&db.pool).await.unwrap();
    drop(guard);
}
