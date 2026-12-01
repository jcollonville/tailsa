-- Synthetic data only: fake VINs, coordinates in the Gulf of Guinea near (0, 0).
update users set totp_enabled = true, must_change_password = false where username = 'admin';
insert into users (username, password_hash, role, totp_enabled) values ('lecteur', 'x', 'user', true) on conflict do nothing;
insert into vehicles (id, vin, name, model, source) overriding system value
values (1, 'TESTVIN0000000001', 'Voiture A', 'Model 3', 'fleet'), (2, 'TESTVIN0000000002', 'Voiture B', 'Model Y', 'fleet')
on conflict do nothing;
insert into vehicle_access (user_id, vehicle_id, role) select id, 1, 'viewer' from users where username = 'lecteur' on conflict do nothing;
delete from sessions;
insert into sessions (id_hash, user_id, expires_at, sudo_until)
select encode(sha256(convert_to('browser-admin-session-000000000000000001', 'UTF8')), 'hex'), id, now() + interval '1 day', now() + interval '1 day' from users where username = 'admin';
insert into sessions (id_hash, user_id, expires_at)
select encode(sha256(convert_to('browser-reader-session-00000000000000001', 'UTF8')), 'hex'), id, now() + interval '1 day' from users where username = 'lecteur';
-- 30 drives over the last days, each with 40 positions 30 s apart.
insert into drives (id, vehicle_id, start_at, end_at, distance_km, duration_s, start_battery_level, end_battery_level,
                    start_odometer_km, end_odometer_km, energy_used_kwh, max_speed_kmh, avg_speed_kmh,
                    start_latitude, start_longitude, end_latitude, end_longitude, source) overriding system value
select g, 1, date_trunc('hour', now()) - (g * interval '7 hours'), date_trunc('hour', now()) - (g * interval '7 hours') + interval '20 minutes',
       10 + g, 1200, 80 - g % 20, 74 - g % 20, 10000 + g * 30, 10010 + g * 31, 1.5 + g * 0.1, 110, 45,
       0.10, 0.20, 0.10 + 0.039 * 0.01 * 40, 0.20 + 0.01 * 0.01 * 40, case when g % 5 = 0 then 'teslamate' else 'poll' end
from generate_series(1, 30) g on conflict do nothing;
-- Temperatures: none on drive 2 (« non mesurée »); on the others a 3-point outside gap whose
-- middle point also lacks the cabin value (the only stretch hatched on the curve).
insert into positions (vehicle_id, recorded_at, latitude, longitude, speed_kmh, power_kw, odometer_km, elevation_m, battery_level, drive_id, source,
                       outside_temp_c, inside_temp_c)
select 1, d.start_at + (p * interval '30 seconds'), 0.10 + p * 0.00039, 0.20 + p * 0.0001, 40 + (p % 10) * 5, 15 + p % 7, d.start_odometer_km + p * 0.25,
       20 + p % 5, d.start_battery_level - p * 0.15, d.id, 'poll',
       case when d.id = 2 or p between 10 and 12 then null else 3 + (p % 4) * 0.5 end,
       case when d.id = 2 or p = 11 then null else 18 + (p % 6) * 0.5 end
from drives d, generate_series(0, 39) p where d.vehicle_id = 1;
update drives d set outside_temp_avg_c = t.outside, inside_temp_avg_c = t.inside
from (select drive_id, avg(outside_temp_c) as outside, avg(inside_temp_c) as inside from positions group by drive_id) t
where t.drive_id = d.id;
insert into charges (id, vehicle_id, start_at, end_at, energy_added_kwh, start_battery_level, end_battery_level, duration_s, cost, is_dc, source,
                     latitude, longitude) overriding system value
select g, 1, date_trunc('hour', now()) - (g * interval '1 day') - interval '3 hours', date_trunc('hour', now()) - (g * interval '1 day') - interval '1 hour',
       20 + g, 40, 80, 7200, case when g % 2 = 0 then 6.3 else null end, g % 3 = 0, 'poll', 0.10, 0.20
from generate_series(1, 8) g on conflict do nothing;
select setval(pg_get_serial_sequence('drives','id'), greatest(1000, (select max(id) from drives)));
select setval(pg_get_serial_sequence('charges','id'), greatest(1000, (select max(id) from charges)));
insert into vehicle_state (vehicle_id, activity, battery_level, odometer_km, latitude, longitude) values (1, 'asleep', 72, 10950, 0.10, 0.20) on conflict do nothing;
