-- Adds the local wheel 'local-gemini19-black' to the choices of vehicles.wheel_render.
--
-- It is not a Tesla code: the server draws it itself from two official renders
-- (Gemini 19" and the same car without wheels) and never sends it to Tesla. The
-- Model Y is the only body that offers it; the server enforces that, the CHECK
-- only lists every value that may be stored.
--
-- The constraint is dropped and recreated with the complete list of 0020 plus the
-- new value. No row is read or rewritten beyond the validation of the new CHECK
-- (vehicles holds a handful of rows). sqlx runs this file in one transaction, so
-- the table never stays without the constraint.
--
-- Rollback (Jean's approval is required for the data change, and for the
-- rollback itself). Run the following in one transaction, then start the
-- previous image:
--   BEGIN;
--   UPDATE vehicles SET wheel_render = NULL
--     WHERE wheel_render = 'local-gemini19-black';
--   ALTER TABLE vehicles DROP CONSTRAINT vehicles_wheel_render_known;
--   ALTER TABLE vehicles ADD CONSTRAINT vehicles_wheel_render_known CHECK (wheel_render IN (
--       'W38B', 'W40B', 'W39B', 'W39P', 'W32P', 'W32D', 'W33D',
--       'WY18B', 'WY19B', 'WY19P', 'WY20P', 'WY21P',
--       'WT19', 'WTAS', 'WTTB', 'WT21', 'WTSG', 'WTAP',
--       'WT20', 'WTSC', 'WT22', 'WTUT'));
--   DELETE FROM _sqlx_migrations WHERE version = 21;
--   COMMIT;
-- Then start the previous image. Without the DELETE, that image will refuse
-- to start, because it will see a later migration recorded than it knows.

ALTER TABLE vehicles DROP CONSTRAINT vehicles_wheel_render_known;

ALTER TABLE vehicles
    ADD CONSTRAINT vehicles_wheel_render_known CHECK (wheel_render IN (
        'W38B', 'W40B', 'W39B', 'W39P', 'W32P', 'W32D', 'W33D',
        'WY18B', 'WY19B', 'WY19P', 'WY20P', 'WY21P',
        'WT19', 'WTAS', 'WTTB', 'WT21', 'WTSG', 'WTAP',
        'WT20', 'WTSC', 'WT22', 'WTUT',
        'local-gemini19-black'
    ));
