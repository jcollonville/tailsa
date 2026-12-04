-- Test data for local development. Run through dev/seed.sh, which sets the
-- variables below and waits for the server to have created the schema.
--
--   :days          number of days of history to generate
--   :lat, :lon     home position; work and the other places sit around it
--   :tz            time zone of the generated daily routine
--   :pw_hash       argon2id hash of the dev password
--   :codes         comma-separated recovery codes, given to both users
--
-- Running it again replaces the previous test data: seeded vehicles are found by
-- their VIN prefix (DEVSEED), places by their dev keys. Other data is left alone.

\set ON_ERROR_STOP on
SET seed.days = :'days';
SET seed.tz = :'tz';

BEGIN;

-- ---------------------------------------------------------------------------
-- Clean the previous run. Drives, charges, samples, positions, state and access
-- go with the vehicles (ON DELETE CASCADE).
-- ---------------------------------------------------------------------------
DELETE FROM vehicles WHERE vin LIKE 'DEVSEED%';
DELETE FROM geofences WHERE source = 'local' AND external_id LIKE 'devseed-%';
DELETE FROM addresses WHERE cache_key LIKE 'devseed:%';

-- ---------------------------------------------------------------------------
-- Users: "admin" (administrator) and "reader" (viewer of the second car).
-- Both are ready to use: no forced password change, and a second factor is on,
-- satisfied by the recovery codes below (no authenticator app needed).
-- ---------------------------------------------------------------------------
INSERT INTO users (username, password_hash, role, must_change_password, totp_enabled)
VALUES ('admin', :'pw_hash', 'admin', false, true),
       ('reader', :'pw_hash', 'user', false, true)
ON CONFLICT (username) DO UPDATE
    SET password_hash = EXCLUDED.password_hash,
        role = EXCLUDED.role,
        must_change_password = false,
        totp_secret = NULL,
        totp_enabled = true;

DELETE FROM recovery_codes
WHERE user_id IN (SELECT id FROM users WHERE username IN ('admin', 'reader'));
INSERT INTO recovery_codes (user_id, code_hash)
SELECT u.id, encode(sha256(convert_to(trim(code), 'UTF8')), 'hex')
FROM users u
CROSS JOIN unnest(string_to_array(:'codes', ',')) AS code
WHERE u.username IN ('admin', 'reader');
DELETE FROM login_throttle;

-- ---------------------------------------------------------------------------
-- Vehicles.
-- ---------------------------------------------------------------------------
INSERT INTO vehicles (vin, name, model, trim_badging, marketing_name, exterior_color,
                      wheel_type, efficiency_kwh_per_km, distance_unit, display_priority)
VALUES ('DEVSEED3LR0000001', 'Stella', 'model3', '74d', 'Model 3 Long Range', 'DeepBlue',
        'Photon18', 0.150, 'km', 1),
       ('DEVSEEDYP00000002', 'Orion', 'modely', 'p74d', 'Model Y Performance', 'PearlWhite',
        'Induction20', 0.170, 'km', 2);

INSERT INTO vehicle_access (user_id, vehicle_id, role)
SELECT u.id, v.id, 'owner' FROM users u, vehicles v
WHERE u.username = 'admin' AND v.vin LIKE 'DEVSEED%'
UNION ALL
SELECT u.id, v.id, 'viewer' FROM users u, vehicles v
WHERE u.username = 'reader' AND v.vin = 'DEVSEEDYP00000002'
ON CONFLICT (user_id, vehicle_id) DO UPDATE SET role = EXCLUDED.role;

-- ---------------------------------------------------------------------------
-- Places: geofences and the matching addresses.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE seed_place (
    key TEXT PRIMARY KEY,
    name TEXT,
    lat DOUBLE PRECISION,
    lon DOUBLE PRECISION,
    radius_m DOUBLE PRECISION,
    billing TEXT,
    price DOUBLE PRECISION,
    road TEXT,
    city TEXT,
    geofence_id BIGINT,
    address_id BIGINT
) ON COMMIT DROP;

INSERT INTO seed_place (key, name, lat, lon, radius_m, billing, price, road, city)
SELECT key, name, :lat + dlat, :lon + dlon, radius_m, billing, price, road, city
FROM (VALUES
    ('home', 'Home', 0.0, 0.0, 80.0, 'per_kwh', 0.21, '12 Rue des Lilas', 'Home Town'),
    ('work', 'Work', 0.045, 0.110, 150.0, NULL, NULL, '3 Avenue du Parc', 'Business Park'),
    ('gym', 'Gym', -0.012, 0.031, 60.0, NULL, NULL, '8 Rue du Stade', 'Home Town'),
    ('market', 'Market', 0.018, -0.027, 100.0, NULL, NULL, 'Place du Marché', 'Old Town'),
    ('sc', 'Supercharger', -0.640, 0.920, 120.0, 'per_kwh', 0.45, 'Aire de la Forêt', 'Motorway'),
    ('coast', 'Holiday house', -1.300, 1.650, 100.0, NULL, NULL, '1 Chemin des Dunes', 'Seaside')
) AS p (key, name, dlat, dlon, radius_m, billing, price, road, city);

WITH g AS (
    INSERT INTO geofences (name, latitude, longitude, radius_m, billing_type, cost_per_unit,
                           source, external_id)
    SELECT name, lat, lon, radius_m, billing, price, 'local', 'devseed-' || key
    FROM seed_place
    RETURNING id, external_id
)
UPDATE seed_place p SET geofence_id = g.id FROM g WHERE g.external_id = 'devseed-' || p.key;

WITH a AS (
    INSERT INTO addresses (latitude, longitude, display_name, name, road, city, country, cache_key)
    SELECT lat, lon, road || ', ' || city, name, road, city, 'France', 'devseed:' || key
    FROM seed_place
    RETURNING id, cache_key
)
UPDATE seed_place p SET address_id = a.id FROM a WHERE a.cache_key = 'devseed:' || p.key;

-- ---------------------------------------------------------------------------
-- Generators.
-- ---------------------------------------------------------------------------

-- One drive with a position every 30 seconds. Returns the end time, odometer
-- and battery level. Battery: capacity_kwh for 100 %, rated range 5 km per %.
CREATE FUNCTION pg_temp.seed_drive(
    v BIGINT, t0 TIMESTAMPTZ, a TEXT, b TEXT, km DOUBLE PRECISION, avg_kmh DOUBLE PRECISION,
    odo DOUBLE PRECISION, batt DOUBLE PRECISION, capacity_kwh DOUBLE PRECISION,
    kwh_per_km DOUBLE PRECISION, outside_c DOUBLE PRECISION,
    OUT end_at TIMESTAMPTZ, OUT end_odo DOUBLE PRECISION, OUT end_batt DOUBLE PRECISION
) LANGUAGE plpgsql AS $fn$
DECLARE
    pa seed_place;
    pb seed_place;
    secs INTEGER := greatest(120, round(km / avg_kmh * 3600));
    steps INTEGER;
    energy DOUBLE PRECISION := km * kwh_per_km * (0.9 + random() * 0.25);
    drop_pct DOUBLE PRECISION;
    d BIGINT;
    seed DOUBLE PRECISION := random() * 6.28;
BEGIN
    SELECT * INTO pa FROM seed_place WHERE key = a;
    SELECT * INTO pb FROM seed_place WHERE key = b;
    steps := secs / 30;
    drop_pct := energy / capacity_kwh * 100;
    end_at := t0 + make_interval(secs => secs);
    end_odo := odo + km;
    end_batt := greatest(3, batt - drop_pct);

    INSERT INTO drives (vehicle_id, start_at, end_at, start_latitude, start_longitude,
                        end_latitude, end_longitude, start_odometer_km, end_odometer_km,
                        distance_km, duration_s, start_battery_level, end_battery_level,
                        start_rated_range_km, end_rated_range_km, energy_used_kwh,
                        avg_speed_kmh, outside_temp_avg_c, inside_temp_avg_c,
                        start_address_id, end_address_id, start_geofence_id, end_geofence_id,
                        source)
    VALUES (v, t0, end_at, pa.lat, pa.lon, pb.lat, pb.lon, odo, end_odo, km, secs,
            round(batt), round(end_batt), round(batt) * 5, round(end_batt) * 5,
            round(energy::numeric, 2), round((km / secs * 3600)::numeric, 1), outside_c,
            21 + random(), pa.address_id, pb.address_id, pa.geofence_id, pb.geofence_id, 'poll')
    RETURNING id INTO d;

    -- Straight line with a gentle bend, slow at both ends.
    INSERT INTO positions (vehicle_id, recorded_at, latitude, longitude, speed_kmh, power_kw,
                           odometer_km, elevation_m, battery_level, rated_range_km,
                           inside_temp_c, outside_temp_c, heading_deg, drive_id, source)
    SELECT v, t0 + make_interval(secs => i * 30),
           pa.lat + (pb.lat - pa.lat) * f + sin(f * pi()) * 0.08 * (pb.lon - pa.lon),
           pa.lon + (pb.lon - pa.lon) * f - sin(f * pi()) * 0.08 * (pb.lat - pa.lat),
           sp,
           CASE WHEN sp < 1 THEN 0 ELSE sp * kwh_per_km * (0.8 + 0.6 * sin(i * 0.7 + seed)) END,
           odo + km * f,
           60 + 25 * sin(f * 5 + seed) + 10 * sin(i * 0.21),
           round(batt - drop_pct * f),
           round(batt - drop_pct * f) * 5,
           21 + random() * 0.5,
           outside_c + 0.5 * sin(i * 0.1),
           mod((degrees(atan2(pb.lon - pa.lon, pb.lat - pa.lat)) + 360)::numeric, 360),
           d, 'poll'
    FROM (
        SELECT i, i::DOUBLE PRECISION / steps AS f,
               CASE WHEN i = 0 OR i = steps THEN 0
                    ELSE greatest(0, avg_kmh * 1.15 * least(1, sin(i::DOUBLE PRECISION / steps * pi()) * 2.2)
                                     + 12 * sin(i * 0.9 + seed))
               END AS sp
        FROM generate_series(0, steps) AS i
    ) s;

    UPDATE drives SET
        max_speed_kmh = s.max_speed, max_power_kw = s.max_power, min_power_kw = s.min_power,
        elevation_gain_m = s.gain, elevation_loss_m = s.loss
    FROM (
        SELECT round(max(speed_kmh)::numeric, 1) AS max_speed,
               round(max(power_kw)::numeric, 1) AS max_power,
               round(least(0, min(power_kw) - 15)::numeric, 1) AS min_power,
               round(sum(greatest(0, de))::numeric) AS gain,
               round(sum(greatest(0, -de))::numeric) AS loss
        FROM (
            SELECT speed_kmh, power_kw,
                   elevation_m - lag(elevation_m) OVER (ORDER BY recorded_at) AS de
            FROM positions WHERE drive_id = d
        ) x
    ) s
    WHERE id = d;
END
$fn$;

-- One charge with a sample every minute (DC) or five minutes (AC). AC charges at a flat power,
-- DC charges taper above 50 %. A NULL t_end leaves the charge open (in progress
-- until now). Returns the end time and battery level.
CREATE FUNCTION pg_temp.seed_charge(
    v BIGINT, t0 TIMESTAMPTZ, place TEXT, batt DOUBLE PRECISION, target DOUBLE PRECISION,
    power_kw DOUBLE PRECISION, dc BOOLEAN, capacity_kwh DOUBLE PRECISION,
    odo DOUBLE PRECISION, outside_c DOUBLE PRECISION, open_until TIMESTAMPTZ,
    OUT end_at TIMESTAMPTZ, OUT end_batt DOUBLE PRECISION
) LANGUAGE plpgsql AS $fn$
DECLARE
    p seed_place;
    step_s INTEGER := CASE WHEN dc THEN 60 ELSE 300 END;
    t TIMESTAMPTZ := t0;
    level DOUBLE PRECISION := batt;
    added DOUBLE PRECISION := 0;
    kw DOUBLE PRECISION;
    peak DOUBLE PRECISION := 0;
    c BIGINT;
BEGIN
    SELECT * INTO p FROM seed_place WHERE key = place;
    INSERT INTO charges (vehicle_id, start_at, latitude, longitude, address_id, geofence_id,
                         is_dc, charger_type, start_battery_level, start_rated_range_km,
                         outside_temp_avg_c, source)
    VALUES (v, t0, p.lat, p.lon, p.address_id, p.geofence_id, dc,
            CASE WHEN dc THEN 'Supercharger' END, round(batt), round(batt) * 5, outside_c, 'poll')
    RETURNING id INTO c;

    LOOP
        kw := CASE WHEN dc THEN power_kw * least(1, greatest(0.25, 1.6 - level / 62))
                   ELSE power_kw END * (0.97 + random() * 0.03);
        peak := greatest(peak, kw);
        INSERT INTO charge_samples (charge_id, recorded_at, battery_level, charger_power_kw,
                                    charger_voltage, charger_current, charge_energy_added_kwh,
                                    rated_range_km, outside_temp_c, source)
        VALUES (c, t, round(level), round(kw::numeric, 1),
                CASE WHEN dc THEN 380 + level ELSE 230 END,
                CASE WHEN dc THEN round((kw * 1000 / (380 + level))::numeric) ELSE round((kw * 1000 / 230 / 3)::numeric) END,
                round(added::numeric, 2), round(level) * 5, outside_c, 'poll');
        INSERT INTO positions (vehicle_id, recorded_at, latitude, longitude, speed_kmh, power_kw,
                               odometer_km, battery_level, rated_range_km, outside_temp_c,
                               charge_id, source)
        VALUES (v, t, p.lat, p.lon, 0, -kw, odo, round(level), round(level) * 5, outside_c, c, 'poll');
        EXIT WHEN level >= target
               OR (open_until IS NOT NULL AND t + make_interval(secs => step_s) > open_until);
        added := added + kw * step_s / 3600 * 0.93;
        level := least(target, level + kw * step_s / 3600 * 0.93 / capacity_kwh * 100);
        t := t + make_interval(secs => step_s);
    END LOOP;

    end_at := t;
    end_batt := level;
    UPDATE charges SET
        end_at = CASE WHEN open_until IS NULL THEN t END,
        end_battery_level = round(level),
        end_rated_range_km = round(level) * 5,
        energy_added_kwh = round(added::numeric, 2),
        energy_used_kwh = round((added / 0.93)::numeric, 2),
        max_power_kw = round(peak::numeric, 1),
        duration_s = extract(epoch FROM t - t0)::INTEGER,
        cost = CASE WHEN p.price IS NOT NULL AND open_until IS NULL
                    THEN round((added / 0.93 * p.price)::numeric, 2) END
    WHERE id = c;
END
$fn$;

-- ---------------------------------------------------------------------------
-- History: a weekday routine (work, sometimes the gym), weekend outings, a
-- monthly trip to the coast with a Supercharger stop, and home charging when
-- the battery runs low. The second car drives less and differently.
-- ---------------------------------------------------------------------------
DO $do$
DECLARE
    days INTEGER := current_setting('seed.days')::INTEGER;
    tz TEXT := current_setting('seed.tz');
    car RECORD;
    day DATE;
    dow INTEGER;
    t TIMESTAMPTZ;
    odo DOUBLE PRECISION;
    batt DOUBLE PRECISION;
    temp DOUBLE PRECISION;
    r RECORD;
    c RECORD;
    trips TEXT[];
    i INTEGER;
    km DOUBLE PRECISION;
    spd DOUBLE PRECISION;
BEGIN
    FOR car IN
        SELECT id, vin, efficiency_kwh_per_km AS eff,
               CASE WHEN vin LIKE 'DEVSEED3%' THEN 75.0 ELSE 78.0 END AS cap,
               CASE WHEN vin LIKE 'DEVSEED3%' THEN 24310.0 ELSE 8120.0 END AS odo0,
               CASE WHEN vin LIKE 'DEVSEED3%' THEN 11.0 ELSE 7.4 END AS ac_kw,
               CASE WHEN vin LIKE 'DEVSEED3%' THEN 250.0 ELSE 170.0 END AS dc_kw
        FROM vehicles WHERE vin LIKE 'DEVSEED%' ORDER BY id
    LOOP
        PERFORM setseed(CASE WHEN car.vin LIKE 'DEVSEED3%' THEN 0.31 ELSE 0.62 END);
        odo := car.odo0;
        batt := 78;
        FOR day IN SELECT generate_series(current_date - days, current_date - 1, '1 day')::DATE LOOP
            dow := extract(isodow FROM day);
            -- Seasonal temperature: cold in January, warm in July.
            temp := 12 - 9 * cos((extract(doy FROM day) - 15) / 365.0 * 2 * pi()) + random() * 4 - 2;

            IF car.vin LIKE 'DEVSEED3%' THEN
                IF dow <= 5 THEN
                    trips := ARRAY['home>work@08:05', 'work>home@18:10'];
                    IF dow IN (2, 4) THEN trips := trips || ARRAY['home>gym@19:30', 'gym>home@21:00']; END IF;
                ELSIF dow = 6 AND extract(day FROM day) BETWEEN 8 AND 14 THEN
                    trips := ARRAY['home>sc@08:30', 'sc>coast@CHARGE', 'coast>sc@16:30', 'sc>home@CHARGE'];
                ELSIF dow = 6 THEN
                    trips := ARRAY['home>market@10:15', 'market>home@11:40'];
                ELSE
                    trips := CASE WHEN random() < 0.5 THEN ARRAY['home>gym@10:00', 'gym>home@11:30'] ELSE ARRAY[]::TEXT[] END;
                END IF;
            ELSE
                IF dow IN (1, 3, 5) THEN
                    trips := ARRAY['home>market@09:20', 'market>home@10:05'];
                ELSIF dow = 7 THEN
                    trips := ARRAY['home>gym@15:00', 'gym>work@16:30', 'work>home@17:45'];
                ELSE
                    trips := ARRAY[]::TEXT[];
                END IF;
            END IF;

            FOR i IN 1 .. coalesce(array_length(trips, 1), 0) LOOP
                SELECT split_part(split_part(trips[i], '@', 1), '>', 1) AS a,
                       split_part(split_part(trips[i], '@', 1), '>', 2) AS b,
                       split_part(trips[i], '@', 2) AS at INTO r;
                IF r.at = 'CHARGE' THEN
                    -- Supercharger stop, then continue at once.
                    SELECT * INTO c FROM pg_temp.seed_charge(car.id, t + interval '3 minutes', 'sc', batt,
                        80, car.dc_kw, true, car.cap, odo, temp, NULL);
                    batt := c.end_batt;
                    t := c.end_at + interval '4 minutes';
                ELSE
                    t := (day + r.at::TIME + make_interval(mins => (random() * 20 - 10)::INTEGER)) AT TIME ZONE tz;
                END IF;
                SELECT 111.0 * sqrt(power(pb.lat - pa.lat, 2) + power((pb.lon - pa.lon) * cos(radians(pa.lat)), 2)) * 1.25
                  INTO km FROM seed_place pa, seed_place pb WHERE pa.key = r.a AND pb.key = r.b;
                km := round((km * (0.97 + random() * 0.06))::numeric, 1);
                spd := CASE WHEN km > 60 THEN 105 WHEN km > 10 THEN 52 ELSE 32 END * (0.9 + random() * 0.2);
                SELECT * INTO c FROM pg_temp.seed_drive(car.id, t, r.a, r.b, km, spd, odo, batt,
                    car.cap, car.eff * CASE WHEN temp < 5 THEN 1.18 ELSE 1 END, temp);
                odo := c.end_odo;
                batt := c.end_batt;
                t := c.end_at;
            END LOOP;

            -- Plug in at home in the evening when below 50 %, charge to 80 % overnight.
            IF batt < 50 THEN
                SELECT * INTO c FROM pg_temp.seed_charge(car.id,
                    (day + time '22:30' + make_interval(mins => (random() * 40)::INTEGER)) AT TIME ZONE tz,
                    'home', batt, 80, car.ac_kw, false, car.cap, odo, temp - 3, NULL);
                batt := c.end_batt;
            END IF;
        END LOOP;

        -- Today: the first car is parked at work, the second is charging at home now.
        day := current_date;
        temp := 12 - 9 * cos((extract(doy FROM day) - 15) / 365.0 * 2 * pi());
        IF car.vin LIKE 'DEVSEED3%' THEN
            t := least(now() - interval '2 hours', (day + time '08:05') AT TIME ZONE tz);
            SELECT * INTO c FROM pg_temp.seed_drive(car.id, t, 'home', 'work', 15.2, 48, odo, batt,
                car.cap, car.eff, temp);
            odo := c.end_odo;
            batt := c.end_batt;
            INSERT INTO vehicle_state (vehicle_id, activity, battery_level, usable_battery_level,
                rated_range_km, ideal_range_km, est_range_km, odometer_km, latitude, longitude,
                heading_deg, speed_kmh, power_kw, inside_temp_c, outside_temp_c, climate_on, locked,
                sentry_mode, charging_state, charge_limit_soc, shift_state, is_dc, software_version,
                last_poll_at, last_data_at, plugged_in, charge_port_door_open,
                tpms_pressure_fl, tpms_pressure_fr, tpms_pressure_rl, tpms_pressure_rr,
                df, dr, pf, pr, fd_window, fp_window, rd_window, rp_window, ft, rt,
                is_user_present, elevation_m, scheduled_charging_mode,
                scheduled_charging_start_time, off_peak_charging_enabled)
            SELECT car.id, 'asleep', round(batt), round(batt) - 1, round(batt) * 5, round(batt) * 5.2,
                   round(batt) * 4.4, odo, p.lat, p.lon, 75, 0, 0, temp + 4, temp, false, true,
                   true, 'Disconnected', 80, 'P', false, '2026.38.6 a1b2c3d4e5',
                   now() - interval '4 minutes', now() - interval '35 minutes', false, false,
                   2.9, 2.9, 2.8, 2.9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                   false, 62, 'StartAt', 23 * 60 + 30, true
            FROM seed_place p WHERE p.key = 'work';
        ELSE
            SELECT * INTO c FROM pg_temp.seed_charge(car.id, now() - interval '95 minutes', 'home',
                greatest(batt, 22), 90, car.ac_kw, false, car.cap, odo, temp, now());
            INSERT INTO vehicle_state (vehicle_id, activity, battery_level, usable_battery_level,
                rated_range_km, ideal_range_km, est_range_km, odometer_km, latitude, longitude,
                heading_deg, speed_kmh, power_kw, inside_temp_c, outside_temp_c, climate_on, locked,
                sentry_mode, charging_state, charger_power_kw, charge_energy_added_kwh,
                charge_limit_soc, shift_state, is_dc, software_version, last_poll_at, last_data_at,
                charger_voltage, charger_current, charge_current_request, plugged_in,
                charge_port_door_open, charge_port_latch, time_to_full_charge_h,
                tpms_pressure_fl, tpms_pressure_fr, tpms_pressure_rl, tpms_pressure_rr,
                df, dr, pf, pr, fd_window, fp_window, rd_window, rp_window, ft, rt,
                is_user_present, elevation_m, scheduled_charging_mode, scheduled_departure_time,
                off_peak_charging_enabled, off_peak_hours_end_time)
            SELECT car.id, 'charging', round(c.end_batt), round(c.end_batt), round(c.end_batt) * 5,
                   round(c.end_batt) * 5.2, round(c.end_batt) * 4.4, odo, p.lat, p.lon, 210, 0,
                   -car.ac_kw, temp + 2, temp, false, true, false, 'Charging', car.ac_kw,
                   s.charge_energy_added_kwh, 90, 'P', false, '2026.38.6 a1b2c3d4e5',
                   now() - interval '1 minute', now() - interval '1 minute', 230, 32, 32, true,
                   true, 'Engaged', round(((90 - c.end_batt) / 100 * car.cap / car.ac_kw)::numeric, 2),
                   3.0, 3.0, 2.9, 2.9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                   false, 58, 'DepartBy', 7 * 60 + 30, true, 6 * 60 + 30
            FROM seed_place p,
                 LATERAL (SELECT cs.charge_energy_added_kwh FROM charge_samples cs
                          JOIN charges ch ON ch.id = cs.charge_id
                          WHERE ch.vehicle_id = car.id ORDER BY cs.recorded_at DESC LIMIT 1) s
            WHERE p.key = 'home';
        END IF;
    END LOOP;
END
$do$;

-- A few notes and tags, as a user would add them.
UPDATE drives SET tag = 'business', note = 'Client visit'
WHERE id IN (SELECT d.id FROM drives d JOIN vehicles v ON v.id = d.vehicle_id
             WHERE v.vin LIKE 'DEVSEED3%' AND d.end_geofence_id =
                   (SELECT geofence_id FROM seed_place WHERE key = 'work')
             ORDER BY d.start_at DESC LIMIT 6);
UPDATE drives SET note = 'Weekend at the coast'
WHERE id IN (SELECT d.id FROM drives d JOIN vehicles v ON v.id = d.vehicle_id
             WHERE v.vin LIKE 'DEVSEED%' AND d.end_geofence_id =
                   (SELECT geofence_id FROM seed_place WHERE key = 'coast'));

COMMIT;

SELECT v.name AS vehicle,
       (SELECT count(*) FROM drives d WHERE d.vehicle_id = v.id) AS drives,
       (SELECT count(*) FROM charges c WHERE c.vehicle_id = v.id) AS charges,
       (SELECT count(*) FROM positions p WHERE p.vehicle_id = v.id) AS positions,
       (SELECT round(sum(distance_km)::numeric) FROM drives d WHERE d.vehicle_id = v.id) AS km
FROM vehicles v WHERE v.vin LIKE 'DEVSEED%' ORDER BY v.id;
