# Browser check (headless Chromium)

Checks Tailsa served by a local Tailsa server, with **synthetic** data (fake VINs, coordinates
around (0, 0)): main journeys, keyboard cursor, forms, deletions, 360 px, dark theme, 44 px
targets, axe-core (WCAG 2.1 AA), no CSP violation and no JavaScript error. The browser runs
with the `fr-FR` locale, so the checks read the French interface.

1. Empty Postgres, tailsa-server started with `MQTT_ENABLED=false`, `TELEMETRY_ENABLED=false`,
   `NOMINATIM_ENABLED=false`, `TESLA_PUBLIC_BASE_URL=http://localhost:4100`,
   `TESLA_LISTEN_ADDR=127.0.0.1:4100` and `TAILSA_WEB_DIR` pointing at `dist/` (`npm run build`).
2. `psql "$DATABASE_URL" -f seed.sql` (after the first start, which applies the migrations).
3. `npm install && npm run check` in this folder. The JSON report is printed; exit code 1 on failure.

Test sessions: fixed tokens in `seed.sql`, valid for one day, local database only. The map
background goes through the server's same-origin cache (`/tiles/p/…`, rewritten style): the
local server must reach `TILE_UPSTREAM` (OpenFreeMap by default, HTTPS required), or the two
“map” checks fail.
