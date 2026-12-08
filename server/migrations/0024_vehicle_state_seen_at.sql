-- When the car itself last confirmed each control state shown and driven by Tailsa.
-- Additive only: 19 nullable columns, no default, no backfill, no check, no index.
--
-- <field>_seen_at   the car's own time of the reading that set <field>: telemetry createdAt,
--                   or the Fleet API vehicle_data block timestamp (charge_state,
--                   climate_state, vehicle_state). Never now(), never set by a command.
--
-- NULL means never confirmed: the value (if any) is assumed after a command, inferred from
-- sleep, or was written by an older logger. The API reports its age as unknown, never 0.
--
-- Writes: a reading replaces <field> only when its time is newer than <field>_seen_at
-- (x_seen_at = GREATEST(EXCLUDED.x_seen_at, vehicle_state.x_seen_at)), so a late or folded
-- telemetry frame cannot bring back an older value.
--
-- Impact: PostgreSQL 11 and later add a nullable column without a default as a catalog
-- change only, so the table is not rewritten. ALTER TABLE takes ACCESS EXCLUSIVE on
-- vehicle_state (one row per car) for the time of the catalog update, normally a few
-- milliseconds. If a transaction holds the table, give up after 5 s (the server fails to
-- start and is restarted) rather than queueing every read and write behind the ALTER.
-- SET LOCAL: sqlx runs each migration in its own transaction, so the setting ends with it.
-- fillfactor 70 leaves room on each page for HOT updates of this one-row-per-car, very
-- frequently updated table; it applies to pages written from now on, no rewrite.
--
-- Rollback (nothing else depends on these columns once the code is rolled back):
--   ALTER TABLE vehicle_state
--       DROP COLUMN climate_on_seen_at, DROP COLUMN is_preconditioning_seen_at,
--       DROP COLUMN battery_heater_on_seen_at, DROP COLUMN locked_seen_at,
--       DROP COLUMN sentry_mode_seen_at,
--       DROP COLUMN df_seen_at, DROP COLUMN dr_seen_at, DROP COLUMN pf_seen_at,
--       DROP COLUMN pr_seen_at, DROP COLUMN ft_seen_at, DROP COLUMN rt_seen_at,
--       DROP COLUMN fd_window_seen_at, DROP COLUMN fp_window_seen_at,
--       DROP COLUMN rd_window_seen_at, DROP COLUMN rp_window_seen_at,
--       DROP COLUMN charge_port_door_open_seen_at, DROP COLUMN charging_state_seen_at,
--       DROP COLUMN charge_limit_soc_seen_at, DROP COLUMN plugged_in_seen_at;
--   ALTER TABLE vehicle_state RESET (fillfactor);
--   DELETE FROM _sqlx_migrations WHERE version = 24;
SET LOCAL lock_timeout = '5s';

ALTER TABLE vehicle_state
    ADD COLUMN climate_on_seen_at TIMESTAMPTZ,
    ADD COLUMN is_preconditioning_seen_at TIMESTAMPTZ,
    ADD COLUMN battery_heater_on_seen_at TIMESTAMPTZ,
    ADD COLUMN locked_seen_at TIMESTAMPTZ,
    ADD COLUMN sentry_mode_seen_at TIMESTAMPTZ,
    ADD COLUMN df_seen_at TIMESTAMPTZ,
    ADD COLUMN dr_seen_at TIMESTAMPTZ,
    ADD COLUMN pf_seen_at TIMESTAMPTZ,
    ADD COLUMN pr_seen_at TIMESTAMPTZ,
    ADD COLUMN ft_seen_at TIMESTAMPTZ,
    ADD COLUMN rt_seen_at TIMESTAMPTZ,
    ADD COLUMN fd_window_seen_at TIMESTAMPTZ,
    ADD COLUMN fp_window_seen_at TIMESTAMPTZ,
    ADD COLUMN rd_window_seen_at TIMESTAMPTZ,
    ADD COLUMN rp_window_seen_at TIMESTAMPTZ,
    ADD COLUMN charge_port_door_open_seen_at TIMESTAMPTZ,
    ADD COLUMN charging_state_seen_at TIMESTAMPTZ,
    ADD COLUMN charge_limit_soc_seen_at TIMESTAMPTZ,
    ADD COLUMN plugged_in_seen_at TIMESTAMPTZ;

ALTER TABLE vehicle_state SET (fillfactor = 70);
