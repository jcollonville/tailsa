-- Per-wheel tyre detail from Fleet API `vehicle_data` (vehicle_state.tpms_*), shown on
-- Tailsa's tyres page. Additive only: 14 nullable columns, no default, no backfill, no
-- rewrite of existing rows.
--
-- tpms_last_seen_{fl,fr,rl,rr}    when the car last measured that wheel's pressure
--                                 (tpms_last_seen_pressure_time_*, Unix seconds, stored as UTC)
-- tpms_soft_warning_{fl,fr,rl,rr} pressure slightly outside the nominal range (needs a check)
-- tpms_hard_warning_{fl,fr,rl,rr} pressure severely outside the nominal range
-- tpms_rcp_front_bar              recommended cold pressure, front axle, bar (tpms_rcp_front_value)
-- tpms_rcp_rear_bar               recommended cold pressure, rear axle, bar (tpms_rcp_rear_value)
--
-- NULL means the car has not reported it yet (or an older logger wrote the row).
--
-- Impact: PostgreSQL 11 and later add a nullable column without a default as a catalog
-- change only, so the table is not rewritten. ALTER TABLE takes ACCESS EXCLUSIVE on
-- vehicle_state (one row per car) for the time of the catalog update, normally a few
-- milliseconds. If a transaction holds the table, give up after 5 s (the server fails to
-- start and is restarted) rather than queueing every read and write behind the ALTER.
-- SET LOCAL: sqlx runs each migration in its own transaction, so the setting ends with it.
--
-- Rollback (nothing else depends on these columns once the code is rolled back):
--   ALTER TABLE vehicle_state
--       DROP COLUMN tpms_last_seen_fl, DROP COLUMN tpms_last_seen_fr,
--       DROP COLUMN tpms_last_seen_rl, DROP COLUMN tpms_last_seen_rr,
--       DROP COLUMN tpms_soft_warning_fl, DROP COLUMN tpms_soft_warning_fr,
--       DROP COLUMN tpms_soft_warning_rl, DROP COLUMN tpms_soft_warning_rr,
--       DROP COLUMN tpms_hard_warning_fl, DROP COLUMN tpms_hard_warning_fr,
--       DROP COLUMN tpms_hard_warning_rl, DROP COLUMN tpms_hard_warning_rr,
--       DROP COLUMN tpms_rcp_front_bar, DROP COLUMN tpms_rcp_rear_bar;
--   DELETE FROM _sqlx_migrations WHERE version = 23;
SET LOCAL lock_timeout = '5s';

ALTER TABLE vehicle_state
    ADD COLUMN tpms_last_seen_fl TIMESTAMPTZ,
    ADD COLUMN tpms_last_seen_fr TIMESTAMPTZ,
    ADD COLUMN tpms_last_seen_rl TIMESTAMPTZ,
    ADD COLUMN tpms_last_seen_rr TIMESTAMPTZ,
    ADD COLUMN tpms_soft_warning_fl BOOLEAN,
    ADD COLUMN tpms_soft_warning_fr BOOLEAN,
    ADD COLUMN tpms_soft_warning_rl BOOLEAN,
    ADD COLUMN tpms_soft_warning_rr BOOLEAN,
    ADD COLUMN tpms_hard_warning_fl BOOLEAN,
    ADD COLUMN tpms_hard_warning_fr BOOLEAN,
    ADD COLUMN tpms_hard_warning_rl BOOLEAN,
    ADD COLUMN tpms_hard_warning_rr BOOLEAN,
    ADD COLUMN tpms_rcp_front_bar DOUBLE PRECISION,
    ADD COLUMN tpms_rcp_rear_bar DOUBLE PRECISION;
