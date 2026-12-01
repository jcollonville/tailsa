// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Migration 0018: CHECK constraints on the values a person can enter
//! (charge cost, charge and drive periods). They are added `NOT VALID`, so
//! existing rows never block the migration; new and updated rows are checked.

use std::borrow::Cow;

use crate::test_util::TestDb;

const VIN: &str = "TESTVIN0000000042";

async fn vehicle(pool: &sqlx::PgPool) -> i64 {
    sqlx::query_scalar("INSERT INTO vehicles (vin) VALUES ($1) RETURNING id")
        .bind(VIN)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn is_check_violation(error: &sqlx::Error, constraint: &str) -> bool {
    error.as_database_error().is_some_and(|db| {
        db.code().as_deref() == Some("23514") && db.constraint() == Some(constraint)
    })
}

#[tokio::test]
async fn the_database_refuses_a_negative_cost_or_an_end_before_the_start() {
    let Some(db) = TestDb::migrated("db_checks_new").await else {
        return;
    };
    let car = vehicle(&db.pool).await;
    let charge = |cost: Option<f64>, minutes: i32| {
        sqlx::query(
            "INSERT INTO charges (vehicle_id, start_at, end_at, cost, source)
             VALUES ($1, now() - interval '2 hours', now() - interval '2 hours' + make_interval(mins => $3), $2, 'manual')",
        )
        .bind(car)
        .bind(cost)
        .bind(minutes)
        .execute(&db.pool)
    };
    charge(Some(6.3), 60).await.unwrap();
    charge(None, 0).await.unwrap();
    let negative = charge(Some(-1.0), 60).await.unwrap_err();
    assert!(
        is_check_violation(&negative, "charges_cost_check"),
        "{negative}"
    );
    let huge = charge(Some(100_001.0), 60).await.unwrap_err();
    assert!(is_check_violation(&huge, "charges_cost_check"), "{huge}");
    let backwards = charge(Some(1.0), -5).await.unwrap_err();
    assert!(
        is_check_violation(&backwards, "charges_period_check"),
        "{backwards}"
    );

    let drive = |minutes: i32| {
        sqlx::query(
            "INSERT INTO drives (vehicle_id, start_at, end_at)
             VALUES ($1, now() - interval '1 day', now() - interval '1 day' + make_interval(mins => $2))",
        )
        .bind(car)
        .bind(minutes)
        .execute(&db.pool)
    };
    drive(20).await.unwrap();
    let backwards = drive(-1).await.unwrap_err();
    assert!(
        is_check_violation(&backwards, "drives_period_check"),
        "{backwards}"
    );
}

#[tokio::test]
async fn existing_rows_never_block_the_migration() {
    let Some(db) = TestDb::create("db_checks_legacy").await else {
        return;
    };
    let full = sqlx::migrate!("./migrations");
    let mut before = sqlx::migrate!("./migrations");
    before.migrations = Cow::Owned(
        full.migrations
            .iter()
            .filter(|migration| migration.version < 18)
            .cloned()
            .collect(),
    );
    let guard = crate::test_util::MIGRATION.lock().await;
    before.run(&db.pool).await.unwrap();
    drop(guard);
    let car = vehicle(&db.pool).await;
    sqlx::query(
        "INSERT INTO charges (vehicle_id, start_at, end_at, cost) VALUES ($1, now(), now() - interval '1 minute', -2)",
    )
    .bind(car)
    .execute(&db.pool)
    .await
    .unwrap();
    let guard = crate::test_util::MIGRATION.lock().await;
    full.run(&db.pool).await.unwrap();
    drop(guard);
    let pending: Vec<String> = sqlx::query_scalar(
        "SELECT conname::text FROM pg_constraint WHERE NOT convalidated
         AND conname IN ('charges_cost_check', 'charges_period_check', 'drives_period_check')
         ORDER BY 1",
    )
    .fetch_all(&db.pool)
    .await
    .unwrap();
    assert_eq!(
        pending,
        [
            "charges_cost_check",
            "charges_period_check",
            "drives_period_check"
        ]
    );
}

#[tokio::test]
async fn a_held_lock_makes_the_migration_fail_cleanly_instead_of_waiting() {
    let Some(db) = TestDb::create("db_checks_lock").await else {
        return;
    };
    let full = sqlx::migrate!("./migrations");
    let migration = full
        .migrations
        .iter()
        .find(|migration| migration.version == 18)
        .unwrap();
    // `SET LOCAL` only lasts inside a transaction: sqlx wraps each migration in
    // one unless the file opts out with `-- no-transaction`.
    assert!(!migration.no_tx);
    assert!(
        migration
            .sql
            .trim_start()
            .lines()
            .any(|line| line.trim() == "SET LOCAL lock_timeout = '5s';")
    );
    let mut before = sqlx::migrate!("./migrations");
    before.migrations = Cow::Owned(
        full.migrations
            .iter()
            .filter(|migration| migration.version < 18)
            .cloned()
            .collect(),
    );
    let guard = crate::test_util::MIGRATION.lock().await;
    before.run(&db.pool).await.unwrap();
    drop(guard);

    // A logger transaction that has read `charges` and is still open.
    let mut logger = db.pool.begin().await.unwrap();
    sqlx::query("SELECT count(*) FROM charges")
        .execute(&mut *logger)
        .await
        .unwrap();
    let started = std::time::Instant::now();
    let guard = crate::test_util::MIGRATION.lock().await;
    let failed = full.run(&db.pool).await.unwrap_err();
    drop(guard);
    let waited = started.elapsed();
    assert!(failed.to_string().contains("lock timeout"), "{failed}");
    assert!(waited < std::time::Duration::from_secs(15), "{waited:?}");
    // Nothing half-applied: no constraint, version 18 not recorded.
    let constraints: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_constraint WHERE conname IN
         ('charges_cost_check', 'charges_period_check', 'drives_period_check')",
    )
    .fetch_one(&db.pool)
    .await
    .unwrap();
    assert_eq!(constraints, 0);
    let recorded: i64 =
        sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations WHERE version = 18")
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
    let guard = crate::test_util::MIGRATION.lock().await;
    full.run(&db.pool).await.unwrap();
    drop(guard);
}

#[tokio::test]
async fn the_rollback_sql_undoes_0018() {
    let Some(db) = TestDb::migrated("db_checks_rollback").await else {
        return;
    };
    // The manual rollback in the pull request description, verbatim.
    let mut tx = db.pool.begin().await.unwrap();
    for statement in [
        "ALTER TABLE charges DROP CONSTRAINT charges_cost_check, DROP CONSTRAINT charges_period_check",
        "ALTER TABLE drives DROP CONSTRAINT drives_period_check",
        "DELETE FROM _sqlx_migrations WHERE version = 18",
    ] {
        sqlx::query(statement).execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();
    let guard = crate::test_util::MIGRATION.lock().await;
    sqlx::migrate!("./migrations").run(&db.pool).await.unwrap();
    drop(guard);
}
