# Live refresh audit

What reaches each screen in real time, where a pushed field was dropped, and what was done.
Scope: `web/src/app/live.ts`, the shell (`tailsa-app.ts`), every screen's `refresh()`, and the
server side that feeds `/api/v1/ws` (`LiveEvent` in `server/src/persist.rs`).

## Mechanism

1. The car streams Fleet Telemetry (or the poller reads `vehicle_data`); the server folds it,
   stores it (`vehicle_state`, `positions`), **then** broadcasts a `LiveEvent` on the WebSocket.
2. The web `LiveFeed` parses each message. `signature()` decides whether it is a change; a change
   becomes a throttled signal, and the shell asks the current screen to `refresh({ quiet: true })`,
   i.e. to re-read its REST endpoints. The message itself was only a signal.
3. Since this audit, a message is also handed at once to the screen of that car (`applyLive`),
   which patches the readings it shows (`lib/live-patch.ts`); the re-read reconciles.

## Where the lag came from (speed, while driving)

| Stage | Before | Now |
|---|---|---|
| Tesla: `VehicleSpeed` `interval_seconds` (`telemetry.rs`) | 10 s (+ up to 0.5 s collector bucket, network) | 1 s (PR #141; needs a config push) |
| Server ingest: one transaction per record, no debounce; broadcast after commit | milliseconds | same |
| Server: reverse geocode runs in the same loop (`settle_addresses`, rate-limited, 15 s timeout) at drive start and end | records queue behind it | same, open (see below) |
| WebSocket send: one frame per event, no coalescing | milliseconds | same |
| Web `signature()`: speed was not in the key | no signal; seen at the next whole km, an activity change or the 45 s re-read | in the key and patched on arrival |
| Web throttle between re-reads | 10 s | 10 s for readings; 1 s for an activity or control change |
| REST re-read then render | 100 to 300 ms | patch renders in one microtask |

Imposed by Tesla: a field is sent only if its value changed and its interval elapsed, and the car
collects in 500 ms buckets: 1 s interval, about 1.5 s end to end at best. Streamed signals cost
1 USD per 150 000, with a 10 USD monthly credit; no rate limit is documented for `interval_seconds`.

## Per field (pushed in `LiveEvent`, shown by a screen)

Status before / after for "a push refreshes the screen".

| Field | Shown on | Before | After |
|---|---|---|---|
| `activity` | overview, fleet, lists | in key | in key, urgent (1 s) |
| `battery_level` | overview, fleet | floor in key, display rounds: stale up to 0.5 % | rounded, patched; telemetry `Soc` deadband 0.1 point (was 1.0), a poll no longer undone by a frame repeating an older level |
| `odometer_km` | overview | floor, up to 1 km late | rounded, patched |
| `inside_temp_c`, `outside_temp_c` | overview | **missing** (reported bug) | 0.1 °C, patched |
| `speed_kmh` | overview (driving), location | **missing** | whole km/h, patched |
| `charger_power_kw`, `charge_energy_added_kwh`, `time_to_full_charge_h` | overview (charging) | **missing** | 0.1 kW / 0.1 kWh / minute, patched |
| `rated_range_km`, `est_range_km` | overview | **missing** (moves between two % steps) | as `fmt.distance`, patched |
| `latitude`, `longitude`, `heading_deg` | overview map, location | **missing** | 5 decimals / whole degree, patched |
| `tpms_pressure_*` | tyres, overview | **missing** | 0.01 bar (re-read) |
| `is_dc`, `software_version`, `update_status`, `charge_status`, `data_source` | overview, charge badge, connection | **missing** | in signature (re-read) |
| `scheduled_*`, `off_peak_*` | overview schedule | **missing** | in signature (re-read) |
| control states (`locked`, `sentry_mode`, `climate_on`, doors, windows, `charging_state`, `charge_limit_soc`, ...) | overview, controls | in signature | in signature, urgent (1 s); a field first seen after the snapshot now counts as a change |

Also fixed: a message that omitted a reading kept the last one only for control fields; readings
are now merged the same way. A reading first seen after the connect snapshot (null there) used to
be ignored; it is a change.

## Per page

All screens implement `refresh({ quiet })`; the shell calls it for the car on screen (and for
every car on pages without one). "Patch" = also updated on arrival.

| Page | Live data | Mechanism after this change | Issues found / follow-up |
|---|---|---|---|
| Fleet | cards per car | re-read (all cars) | no patch; 10 s |
| Overview | status, battery, range, speed, power, temps, odometer, map | re-read + **patch** (summary and position) | `ts-overview-map` got a new `point` array on every render and jumped each time; now the array is reused while the car has not moved |
| Location | position, heading, speed | re-read + **patch** | place name and address come from the re-read |
| Tyres | pressures, warnings | re-read; pressures in signature | warnings and last-seen are not in `LiveEvent` (server: report only) |
| Controls | control states | re-read, urgent on a flip | `age_s` (freshness) is computed server side, not pushed |
| Drives, charges (lists) | open drive or charge, totals | re-read | heavy at 1 per 10 s while driving; candidate for an opt-out |
| Drive / charge detail | open session: route, curves | re-read while the session is open (skipped once it has ended) | follows the position and power signature; 10 s |
| Stats | aggregates | re-read of 3 endpoints on every signal | wasteful while driving; follow-up: skip when no session is open |
| Connection, system, settings, security, users, profile | admin data | re-read, skipped while a form or a confirmation is open | not live data; unchanged |
| Charge new, login, setup, install | none | no refresh | none |

No page uses `hasChanged`, `shouldUpdate` or a memo that could drop a field; `settle()` keeps the
same object only for an unchanged error. `ts-route-map` compares route points (`sameLine`) but
`point` is compared by reference, which is right for a moving car.

## Server cross-check (is every displayed field pushed?)

Pushed: all of the above (test `frame_carries_every_field_the_web_live_feed_reads`, so a rename
shows up in CI). **Not pushed, displayed:** `tyres_detail` (last seen, soft and hard warnings),
`telemetry_notice` and `telemetry_health` (only in the connect snapshot), `age_s`, `last_error`,
the resolved `place`/address. They reach the screen with the next re-read (at most 10 s after
any change, 45 s otherwise). Adding them to `LiveEvent` changes the MQTT payload too: left out.

## Open

- Reverse geocoding blocks the telemetry loop at drive start and end (`write_observation` awaits
  `settle_addresses`; Nominatim rate limit, 15 s timeout): records behind it show late. Fix needs
  the address jobs spawned from an `Arc<Archive>`; not trivial, not done.
- `Location` streams every 3 s (`positions` rows per record while a drive is open): 1 s would
  triple that growth. DBA decision.
- Stats and list pages re-read heavy endpoints on every signal.
- The "updated N min ago" text only moves when the screen renders (now at every push).
