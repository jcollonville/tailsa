-- Per-vehicle choice of the wheels drawn on the official Tesla render.
-- Additive only: one nullable column, no rewrite, no backfill.
--
-- wheel_render  Tesla compositor wheel code picked in Réglages. NULL means
--               Automatique: the wheel is derived from wheel_type, which stays
--               exactly what the car declares and is still filled by the sync.
--               The CHECK lists only codes verified to draw wheels for some body;
--               the server also restricts the choice to the vehicle body.
--
-- Rollback: ALTER TABLE vehicles DROP COLUMN wheel_render;

ALTER TABLE vehicles
    ADD COLUMN wheel_render TEXT
    CONSTRAINT vehicles_wheel_render_known CHECK (wheel_render IN (
        'W38B', 'W40B', 'W39B', 'W39P', 'W32P', 'W32D', 'W33D',
        'WY18B', 'WY19B', 'WY19P', 'WY20P', 'WY21P',
        'WT19', 'WTAS', 'WTTB', 'WT21', 'WTSG', 'WTAP',
        'WT20', 'WTSC', 'WT22', 'WTUT'
    ));
