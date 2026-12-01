-- Values a person can enter (console or Tailsa): charge cost, charge and drive periods.
-- The server already validates them; these CHECKs keep a bad write out of the table.
--
-- NOT VALID: no table scan and only a brief lock while the constraint is added; existing
-- rows are not checked, so they can never block the deployment. New rows and updated
-- rows are checked. After auditing existing rows (see the pull request), a DBA can run,
-- without blocking writes:
--   ALTER TABLE charges VALIDATE CONSTRAINT charges_cost_check;
--   ALTER TABLE charges VALIDATE CONSTRAINT charges_period_check;
--   ALTER TABLE drives VALIDATE CONSTRAINT drives_period_check;
--
-- Energy (kWh) and battery (%) come from the car, not from a form, and are left out:
-- an unexpected sensor value must not make the logger fail to close a drive or charge.

-- The ALTERs still take a brief ACCESS EXCLUSIVE lock. If a logger transaction holds
-- charges or drives, give up after 5 s (the server fails to start and is restarted)
-- rather than queueing every later read and write behind the waiting ALTER.
-- SET LOCAL: sqlx runs each migration in its own transaction (no `-- no-transaction`),
-- so the setting ends with it.
SET LOCAL lock_timeout = '5s';

ALTER TABLE charges
    ADD CONSTRAINT charges_cost_check
    CHECK (cost IS NULL OR (cost >= 0 AND cost <= 100000)) NOT VALID;

ALTER TABLE charges
    ADD CONSTRAINT charges_period_check
    CHECK (end_at IS NULL OR end_at >= start_at) NOT VALID;

ALTER TABLE drives
    ADD CONSTRAINT drives_period_check
    CHECK (end_at IS NULL OR end_at >= start_at) NOT VALID;
