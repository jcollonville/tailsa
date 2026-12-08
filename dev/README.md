# Local development stack

Ubuntu setup, daily workflow, `web.lock` and image publishing: [CONTRIBUTING.md](../CONTRIBUTING.md).

Two scripts run the whole project on one machine, with test data. They need
Rust, Node.js 22 or newer, curl and Docker (or a Postgres you already run), and
the Tailsa repository next to this one (`../tailsa-app`, or set `TAILSA_DIR`).

```bash
git clone https://github.com/jcollonville/tailsa-app.git ../tailsa-app
dev/up.sh       # Postgres + tesla-logger + Tailsa (Vite); Ctrl-C stops them
dev/seed.sh     # in another terminal: test data and two users
```

Then open <http://localhost:5173> and sign in as `admin` (or `reader`) with the
password `tailsa-dev-password` and one of the recovery codes `seed.sh` prints
(`dev-code-01` … `dev-code-10`, each usable once until the next seed).

## dev/up.sh

The settings sit at the top of the script; each one can be overridden from the
environment.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DB_MODE` | `docker` | `docker` starts a Postgres container; `external` uses `DATABASE_URL` as is |
| `DB_PORT` | `55432` | Host port of the Postgres container |
| `DB_NAME`, `DB_USER`, `DB_PASSWORD` | `tesla_logger`, `tesla_logger`, `tesla-logger-dev` | Database and role |
| `DB_IMAGE`, `DB_CONTAINER` | `postgres:17`, `tesla-logger-dev-db` | Container image and name |
| `DATABASE_URL` | built from the above | Connection string given to the server |
| `STOP_DB_ON_EXIT` | `false` | Stop the container on exit (the data stays in `.dev/pgdata`) |
| `SERVER_HOST`, `SERVER_PORT` | `127.0.0.1`, `4000` | tesla-logger listen address |
| `CARGO_PROFILE` | `dev` | `dev` or `release` build |
| `RUST_LOG` | `info,tesla_logger=debug` | Server log filter |
| `FRONT_MODE` | `vite` | `vite` (hot reload, proxied to the server), `dist` (built and served by the server) or `none` |
| `TAILSA_DIR` | `../tailsa-app` | Tailsa checkout |
| `WEB_HOST`, `WEB_PORT` | `localhost`, `5173` | Vite address |
| `DATA_DIR` | `.dev` | Database volume, keys, logs (`.dev/logs/server.log`, `web.log`) |
| `ADMIN_PASSWORD` | `tailsa-dev-password` | First admin's password on an empty database |
| `CAR_RENDERS_ENABLED`, `NOMINATIM_ENABLED` | `false` | Optional outbound features |
| `TOTP_REQUIRED` | `false` | Second factor at sign-in / setup (`true` in production) |
| `TILE_UPSTREAM` | default basemap | `off` disables the map tiles |
| `TIME_ZONE` | `Europe/Paris` | `TESLA_TIMEZONE` for the server |

The Tesla settings and `TESLA_LOGGER_UI_PASSWORD` are set, so the server starts
without the first-run setup API and never contacts Tesla; the connection page
shows the steps but cannot sign in. The logger is API-only; Vite serves Tailsa.
To exercise the install wizard, clear `users`, unset `TESLA_LOGGER_UI_PASSWORD`,
and open the Vite app. Use `localhost` in the browser: the session cookie is
`Secure`, which browsers accept over plain HTTP only there. Live updates fall
back to polling behind Vite, which does not proxy WebSockets (`/api`, `/tiles`,
and `/healthz` are proxied).

## dev/seed.sh

Fills the database through `dev/seed.sql` (psql from the container, or a local
`psql` with `DB_MODE=external`). Running it again replaces the test data only:
cars whose VIN starts with `DEVSEED`, the dev places, and the two users'
password and recovery codes.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DAYS` | `180` | Days of history before today |
| `HOME_LAT`, `HOME_LON` | `48.8566`, `2.3522` | Home position; the other places sit around it |
| `TIME_ZONE` | `Europe/Paris` | Time zone of the daily routine |
| `RECOVERY_CODES` | `dev-code-01` … `dev-code-10` | Comma-separated second-factor codes |
| Database variables | as in `up.sh` | |

What it creates:

* Users `admin` (administrator, owner of both cars) and `reader` (viewer of
  Orion), ready to use: no forced password change, recovery codes as second step.
* Two cars: Stella (Model 3 Long Range, parked at work, asleep, sentry on,
  scheduled charge) and Orion (Model Y Performance, charging at home now, with
  an open charge).
* Places with geofences and addresses: Home (priced per kWh), Work, Gym, Market,
  a Supercharger and a holiday house.
* Drives with a position every 30 seconds: weekday commutes, gym evenings,
  Saturday market, a monthly trip to the coast with Supercharger stops, seasonal
  outside temperatures and winter consumption.
* Charges with samples: overnight AC at home below 50 %, tapering DC sessions,
  costs from the place's price; a few drive notes and tags.

180 days come to about 700 drives, 45 charges and 18,000 positions, in a few
seconds.
