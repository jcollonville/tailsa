-- Driver climate setpoint in °C (Fleet `climate_state.driver_temp_setting`, or the
-- value of a `set_temperature` command until the car confirms it).
--
-- Nullable, no default, no backfill: unknown stays unknown. PostgreSQL 11+ adds a
-- nullable column without a default as a catalog change, so `vehicle_state` is not
-- rewritten. Give up after 5 s rather than queue every read behind the lock.
--
-- Rollback:
--   ALTER TABLE vehicle_state DROP COLUMN driver_temp_c;
--   DELETE FROM _sqlx_migrations WHERE version = 25;
SET LOCAL lock_timeout = '5s';

ALTER TABLE vehicle_state ADD COLUMN driver_temp_c DOUBLE PRECISION;
