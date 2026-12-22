# Browser check (headless Chromium)

Checks Tailsa against a local Tailsa server, with **synthetic** data (fake VINs, coordinates
around (0, 0)): main journeys, keyboard cursor, forms, deletions, 360 px, dark theme, 44 px
targets, axe-core (WCAG 2.1 AA), no CSP violation and no JavaScript error. The browser runs
with the `fr-FR` locale, so the checks read the French interface.

The checks expect a **single origin** at `http://localhost:4100` that serves the SPA (with the
production CSP from `web/docker/Caddyfile`) and proxies logger routes to the API. The server no
longer serves HTML (`TAILSA_WEB_DIR` was removed).

1. Empty Postgres; start `tailsa-server` with `MQTT_ENABLED=false`, `TELEMETRY_ENABLED=false`,
   `NOMINATIM_ENABLED=false`, `TESLA_PUBLIC_BASE_URL=http://localhost:4100`,
   `TESLA_LISTEN_ADDR=127.0.0.1:4000` (API on 4000).
2. `npm run build` in `web/`, then put a reverse proxy on `:4100` like `deploy/Caddyfile`
   (logger routes → `:4000`, the rest → the static `dist/` with the headers from
   `web/docker/Caddyfile`, `TESLA_DOMAIN=localhost`), or run the local `tailsa-web` image the
   same way.
3. `psql "$DATABASE_URL" -f seed.sql` (after the first start, which applies the migrations).
4. `npm install && npm run check` in this folder. The JSON report is printed; exit code 1 on failure.

Test sessions: fixed tokens in `seed.sql`, valid for one day, local database only. The map
background goes through the server's same-origin cache (`/tiles/p/…`, rewritten style): the
local server must reach `TILE_UPSTREAM` (OpenFreeMap by default, HTTPS required), or the two
“map” checks fail.
