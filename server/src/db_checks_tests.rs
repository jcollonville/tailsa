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
