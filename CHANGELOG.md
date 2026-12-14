# Changelog

Versions follow [Semantic Versioning](https://semver.org). Docker images are tagged
`X.Y.Z`, `X.Y` and `X`; `latest` follows the newest release, `main` the default branch.

## Unreleased

### Added
- Deploy: `install.sh` is a guided setup that ends with Tailsa running and linked to Tesla. Eleven
  steps, each checked before the next (retry or quit on failure): prerequisites (offers to install
  Docker, falls back to `sudo docker`), DNS, Docker project and ports (below), `.env`, containers healthy, Let's Encrypt
  certificate and public key, Tesla developer application (opens the portal with the exact values;
  the client ID and secret are checked with a partner token), admin account (the script answers the
  first-run wizard with its own `TESLA_SETUP_CODE`), partner registration, Tesla sign-in in the
  browser (polled until the token has every scope), virtual key (can be left for later). Running it
  again resumes or checks an install. Image versions default to `latest`.
- Deploy: the installer chooses the Docker project name (`COMPOSE_PROJECT_NAME`, `tailsa` or the next
  free one; an existing install keeps its own) and scans the ports in use. When 80/443 are taken it
  offers: Caddy on other free ports (router forwarding), going through the nginx or Apache of the
  host (it writes and enables the site, tests and reloads, opens ufw/firewalld, installs certbot and
  gets the certificate with redirect), or a reverse proxy of your own (it waits until HTTPS reaches
  Tailsa). Compose: host ports `TAILSA_HTTP_PORT`, `TAILSA_HTTPS_PORT`, `TAILSA_TELEMETRY_PORT`
  (defaults 80, 443, 4443); Caddyfile: site `TAILSA_SITE_ADDRESS` (default the domain) and
  `trusted_proxies` from `TAILSA_CADDY_TRUSTED_PROXIES` (default none). Existing installs are unchanged.
- Server: `POST /api/v1/vehicles/{id}/wake` (signed-in owner or admin, CSRF header, like the
  commands). It wakes the car with Fleet API `wake_up` (billable) and waits up to about 35 s
  (8 tries, 5 s apart), then answers `online`, `asleep_timeout` or `error`. **At most one
  `wake_up` per car every 30 s**: pulls at the same time share one wake, and a pull within 30 s of
  the last start gets its answer. A car that is driving, charging or updating is awake already and
  is not woken. On `online`, the poller reads the car (`vehicle_data`) at once and 10 s later.
  Nothing about the car's position, VIN or token is logged. No migration.
- Web: pull down on the overview (no button) re-opens the live connection, wakes the car, shows
  « Réveil de la voiture… » then « Connectée » / « La voiture ne répond pas » in the status region,
  and reads the car again (now, then after 2 s and 12 s). Replaces the old pull that only read
  the stored state. A viewer, or a server without key, just gets the reload.

### Changed
- Web: loading shows a centered spinner instead of the « Chargement… » line (app start, first load of
  a screen, end of the account setup), and a small one below a list loading its next page. The text
  stays for screen readers (`role="status"`). Reduced motion: a slow fade instead of the turn.
- Web: when the connection comes back after an outage, and on every pull-to-refresh, the screen
  shown reads all its data again from the server, bypassing the HTTP cache (`cache: "no-store"`).
  On the overview this includes the controls state, which a quiet refresh skipped; a list is read
  again from the first page down to the depth already loaded (a refresh used to drop back to the
  first page); a finished trip or charge is read again (a quiet refresh skipped it). The base pages
  are read ahead again after a reconnect. Shown data stays until the fresh answer arrives; a failed
  refresh is reported by the banner only. Pull-to-refresh keeps its wake and reconnect behaviour.
- Web: a failed automatic refresh no longer shows « La mise à jour automatique a échoué… » on the
  screen; the connection banner is the only report. The banner now also appears when a background
  read fails while the live socket still says it is open, when the device goes offline, and (through
  a check of the server every 30 s) on pages that do not re-read by themselves, such as a finished
  trip or charge.
- Web: offline, the trips and charges lists (including pages loaded by scrolling), trip and charge
  details and the three stats periods are readable from the cache; the first pages, the stats and the
  newest details are read ahead after a successful start. The car image is kept by the service worker
  and shown offline. No server change, no migration.
- Web: cache-first start. The app opens on the last known state kept in IndexedDB (last boot answer
  and each screen's last read, bound to the account, 7 days at most, emptied on sign-out and on a
  lost session; no CSRF token, VIN or position in the boot answer) and refreshes behind it. A banner
  under the top bar says « Reconnexion au serveur… » while the connection is being established or
  lost, turns red « Impossible de joindre le serveur… » (with a retry button) after 10 s without a
  connection, and retries in the background. Until the server is connected the vehicle commands, the
  wake of pull-to-refresh and the write buttons are disabled. The service worker now precaches the
  entry files of the build and serves the shell from the cache first (refreshed behind it); its cache
  name is now really replaced per build (the placeholder was substituted in a comment). New token
  `--ts-on-danger`. No server change, no migration.
- Web, overview quick buttons: the lock is green (`--ts-success`) when the car is unlocked and red
  (`--ts-danger`) when it is locked (it was red only when unlocked, neutral when locked). The
  climate button is blue when the climate is running (new token `--ts-climate`, `#0b5cad` light,
  `#6cb6ff` dark); sentry on keeps its orange. The battery percentage is 20 % smaller
  (`clamp(2.2rem, 1.76rem + 2.4vw, 2.8rem)`, `%` sign × 0.8). The temperature labels read « Int. »
  and « Ext. » (full word kept for screen readers and as tooltip). The realtime speed is 20 % larger
  under « En route » (the place keeps its size), in the location page speed row and in « Roule à … »
  on the vehicle card.
- Web: while driving, the live driving info is bold (font-weight 700). Overview: the speed and the
  place/road on the small line under « En route » (same size, text colour instead of muted), and the
  road chip on the overview map marker. Location page: a new « Vitesse » row while driving, and the
  place, the address and the position in bold. Fleet card: « Roule à … km/h » in bold. The location
  page reads the car status from the summary (one extra read) and follows the pushed `activity`.
- Server: Fleet Telemetry `VehicleSpeed` is sent when it changed by 0.1 mph (was 1 mph), so a stop
  in D reaches 0 instead of keeping the last small sample. **The car gets it only when the
  telemetry configuration is pushed again.**
- Web: under « En route », when no geofence or cached address is known, the place is the road name
  read by the overview map from the tiles it already loaded (nothing is sent anywhere).
- Web: the position marker of the overview is now a shared puck (`ts-heading-puck`): a blue dot with
  a white ring and, drawn on top of the dot and the halo, a white navigation arrow (Google Maps
  style) turned to the heading. The small chevron that peeked out above the dot is gone. The same
  puck is used on the location page (large map) and on the drawn fallback mini-map.
- Web: while driving, the speed and the place are shown on one small line under « En route », in
  the same style as « Prévue à HH:MM » under « Branchée ». The speed frame under the battery bar
  is removed.
- Server: in telemetry mode, a charge whose stream is silent (no record for `TELEMETRY_FRESH_SECS`) is read back with `vehicle_data` every `POLL_CHARGE_SECS` (default 15 min) instead of every `POLL_TELEMETRY_FALLBACK_SECS` (default 1 h), never more rarely than before. Up to 3 more billable `vehicle_data` calls per hour, only during a charge without telemetry. Parked and driving are unchanged; an asleep car is not read (no wake). The budget caps still apply.

### Added
- Server: `schedule.charge_at` (RFC 3339 with the offset of the car's timezone, from the same
  `TESLA_TIMEZONE` setting as the app schedule start) and `schedule.charge_zone` (IANA name),
  additive. `charge_at` is the next planned charge start with its day: the app window's day when
  the time comes from the app schedules, otherwise the next occurrence of the legacy start time.
  `charge_minute` is unchanged. No migration, no new Tesla call.
- Web: the overview shows the day with the time of the planned charge: « Prévue aujourd'hui à
  22:00 », « Prévue demain à 02:00 », « Prévue lun. à 02:00 » (2 to 6 days away), or the short date
  from 7 days. Formatted with `Intl`, in the car's timezone, counting calendar days (midnight and
  DST safe). The full date is in `title` and `aria-label`. An older server without `charge_at`
  keeps « Prévue à HH:MM ».

### Fixed
- Server + web: the planned charge time (« Prévue à HH:MM ») was missing for a plugged car shown
  « Hors ligne » or « Endormie ». Two causes: the app charge schedules were only read when the
  displayed status was « Branchée » (and `activity` offline/asleep is tested before plugged), and a
  legacy « StartAt » without a start time gave `charge: true` with no minute, which blocked the
  app start time. The app schedules are now read from the cable state (plugged, not charging),
  and a legacy StartAt without a time takes the next start of the app schedules. New additive
  field `schedule.plugged_idle` (cable plugged and not charging); the web shows « Prévue à HH:MM »
  whenever the car is plugged and not charging, whatever the displayed status. The displayed status
  priority is unchanged. No migration, no new Tesla call.
- Web: under « En route », the bold speed and place were shown in the dark green of the status
  label: they are `<strong>` elements inside `<p class="status driving">`, and `.status.driving strong`
  won over `.driving-line .driving-value`. They now use the main text colour (neutral, light and dark
  themes) and stay bold. The « En route » label keeps its status colour.
- Server: a car in Park no longer shows a leftover speed (1 km/h) while the overview still says
  « En route »: the displayed speed (summary, location, live websocket) is 0 when the gear is P.
  The telemetry subscription asks for `VehicleSpeed` only when it changed by 1 mph, so the drop
  to 0 can be skipped by the car and the last small sample stayed.
- Server: the battery level follows the car more closely. Telemetry `Soc` is now sent after a
  change of 0.1 point (was 1.0), at most every 10 s, so the whole percent on screen is at most one
  interval behind the car instead of up to a full point (minutes during an AC charge). About
  200 more streamed signals an hour while driving, 100 while charging (1 USD per 150 000); no
  extra `vehicle_data` call. **The new deadband reaches the car only when the telemetry
  configuration is pushed again** (the logger does not re-send it by itself: no field is added).
- Server: a `vehicle_data` read of the battery was undone by the next telemetry message. The
  folded telemetry frame keeps the last level the car sent and carries it on every payload (gear,
  speed...), with a newer frame time, so it replaced the fresher level of the poll in the row and in
  the pushed frame until the next `Soc` message. Each level now carries the time the car measured it
  (telemetry payload time, `charge_state.timestamp` for a poll); the level measured last wins.
- Server: every read of the charge schedules is now logged the same way, whichever poll brought it
  (`INFO charge schedules read`: `total`, `enabled`, `start_windows`; counts only), and a
  `vehicle_data` answer **without** the `charge_schedule_data` block is a `WARN` and no longer
  counts as "read, no schedule": it is retried after 30 min, then 1 h, 2 h, 4 h at most, instead
  of waiting 4 h. A read that fails is retried after 30 min too.
- Server: the planned charge time ("Prévue à HH:MM" under "Branchée") now follows the charge
  schedules of the Tesla app. Since firmware 2024.26 they live in `charge_schedule_data`, and the
  legacy `scheduled_charging_*` fields stay `Off`, so nothing was shown. The poll now asks for
  `charge_schedule_data`; only the start windows (days, minute) are kept, in memory, never the
  schedules' position. While a car is plugged in and awake, they are re-read at most every 4 h
  even under fresh telemetry (never waking the car). No migration.
- Web: the heading arrow of the overview marker now touches the position dot (its base is on the
  dot's edge, 8 px from the centre; it used to float 8 px away) and is smaller (12 x 8 px). The
  drawn fallback mini-map arrow moves in the same way. The rotation was already right: it turns
  clockwise about the dot's centre, 0° = north. The direction looked wrong because the heading
  itself is not streamed: `GpsHeading` is not in the telemetry subscription, so the arrow keeps
  the heading of the last `vehicle_data` poll (see the separate server PR).

### Added
- Fleet Telemetry: `GpsHeading` (degrees, 0 = north, clockwise) is now subscribed, every 2 s at
  most and only when it changed by 5°. It was parsed but never requested, so the heading arrow of
  the overview kept the heading of the last `vehicle_data` poll. **The car gets the new field only
  when the telemetry configuration is pushed again** (the logger re-sends it when an installed
  config lacks a subscribed field).

### Added
- `latest` tag on both images (`ghcr.io/jcollonville/tailsa-server`, `ghcr.io/jcollonville/tailsa-web`)
  for pushes to `main`, next to `main` and the commit tag.
- `TAILSA_SERVER_VERSION` and `TAILSA_WEB_IMAGE` accept a tag (`latest`, `main`, `sha-<sha>`) or a
  digest (`sha-<sha>@sha256:<digest>`, `…@sha256:<digest>`). New `deploy/check-env.sh`, run by
  `install.sh` and tested in CI: checks the format, refuses the former `TESLA_LOGGER_VERSION`,
  notes a moving tag. The digest-only requirement on `TAILSA_WEB_IMAGE` is removed.
- Web: the overview's top card is redesigned. The basemap with the car is a full-width header, with
  the label of the road under the car (read from the tiles' own features) in a chip by the position
  dot. Below: address and odometer, state with the last update time, the level in large type with
  the range, a slim blue-to-violet battery bar with the charge-limit marker, then the cabin and
  outside temperatures and three round buttons (lock, sentry, climate; `aria-pressed`, same
  commands and confirmation as before, read-only with a tooltip without control rights).

### Changed
- Fleet Telemetry: the fields the screens show live are streamed at short intervals, so the
  displayed values follow the car within seconds: speed and gear 1 s (speed was 10 s), charge
  state and charging power 5 s (was 60 s), battery level, range, odometer, charge energy, charge
  limit and the temperatures 10 s (was 60 to 300 s), control states 1 s (was 5 s). Position stays
  at 3 s. A field is still sent only when its value changed, so a parked car stays quiet; while
  driving this is about 6 000 streamed signals an hour (about 2 200 before), roughly 0,04 USD at
  Tesla's 1 USD per 150 000 signals, inside the monthly 10 USD credit. **The new intervals reach
  the car only when the telemetry configuration is pushed again** (the Tailsa or console "push
  telemetry configuration" action after deploying the server): the logger re-sends the config on
  its own only when a field is missing or the hostname changed.

### Fixed
- Web: live readings refresh in real time. The live feed's change signature ignored most pushed
  fields (temperatures, speed, charge power, range, position, tyre pressures, firmware, schedule...),
  so on a parked or driving car they waited for the 45 s re-read. They are now compared at the
  precision the screens print, a message is shown at once on the overview and the location
  (`lib/live-patch.ts`) and an activity or control change re-reads within 1 s. Findings per page:
  `docs/live-refresh-audit.md`. Faster streaming of the speed and other fields needs the server
  change in #141 and a telemetry config push.

### Changed (breaking for existing deployments)
- The former name `tesla-logger` is gone from the product: the server image is published only as
  `ghcr.io/jcollonville/tailsa-server` (no more `ghcr.io/jcollonville/tesla-logger`), the image
  has no `tesla-logger` link (binary `tailsa-server` only), and its user is `tailsa` (uid 10001
  unchanged, file ownership unaffected).
- Compose services renamed: `tesla-logger` → `tailsa-server`, `tailsa` → `tailsa-web`
  (`deploy/` and `server/`). Update `docker-compose.yml` and `Caddyfile` together, then
  `docker compose up -d --remove-orphans`. Volume keys are unchanged, so volume names
  (`<project>_logger-data`, `<project>_postgres`, `<project>_caddy-*`) and data are kept.
- `.env` keys renamed, no fallback: `TESLA_LOGGER_VERSION` → `TAILSA_SERVER_VERSION`,
  `TESLA_LOGGER_UI_PASSWORD` → `TAILSA_ADMIN_PASSWORD`, `TESLA_LOGGER_ENV_FILE` →
  `TAILSA_ENV_FILE`. The server logs a WARN when a former key is still set. Build arg
  `TESLA_LOGGER_REVISION` → `TAILSA_REVISION`; `install.sh` no longer reads `TESLA_LOGGER_RAW`,
  `TESLA_LOGGER_DIR`.
- MQTT client id `tailsa-server` (was `tesla-logger`); authenticator issuer `Tailsa` for new TOTP
  enrolments (existing authenticator entries keep working). Dev database container `tailsa-dev-db`
  (remove the old `tesla-logger-dev-db` once; its data lives in the dev data dir).
- Kept on purpose (persistent state or external registrations): Postgres database and role
  `tesla_logger` and dump names `tesla_logger-*.dump`, cookie `__Host-tl_session`, MQTT prefix
  `tesla_logger` and Home Assistant discovery ids `tesla_logger_<vin>_…`, token encryption salt,
  OAuth paths, `TESLA_*` settings, `tl-*` elements, the `jcollonville/ha-tesla-logger` repository.

### Changed
- The project is named **Tailsa**; the repository becomes `jcollonville/tailsa` (formerly
  `tesla-rs`, GitHub redirects). Layout: `server/` (crate and binary `tailsa-server`), `web/`
  (`tailsa-web`), `app/android/` (Android app, moved out of `web/`; `app/ios/` later), `ha/`
  (`@jcollonville/tailsa-ha` 0.2.0, formerly `ui/` and `@jcollonville/tesla-logger-ui`; bundle
  `dist/tailsa-ha.js`, releases `ha-v*`; elements `tl-*` and tokens `--tl-*` unchanged).
- Server image `ghcr.io/jcollonville/tailsa-server`, also published as
  `ghcr.io/jcollonville/tesla-logger` (same digest and tags) during the transition. The image
  binary is `tailsa-server`; `tesla-logger` remains as a link to it.
- `TAILSA_SERVER_VERSION` replaces `TESLA_LOGGER_VERSION` in `.env`; the former name is still read
  when the new one is unset. Versions published before the rename exist only as `tesla-logger`.
- Log targets follow the crate name: `RUST_LOG=tesla_logger=debug` becomes `tailsa_server=debug`.
- User-Agent sent to Nominatim, the tile server, Tesla renders, DEM downloads and webhooks:
  `tailsa-server/<version>`. Backup download name: `tailsa.sql`. OpenAPI title: `Tailsa server API`.
- Unchanged on purpose: Postgres database and role `tesla_logger`, Compose service `tesla-logger`
  and volumes, cookies, MQTT topics and discovery ids, OAuth paths, token encryption salt, `TESLA_*`
  runtime settings.
- Tailsa moved into this repository: `web/` (imported from `jcollonville/tailsa-app` with its
  history, `git subtree`), Android app in `web/android/`. One CI workflow with path filters
  (`server`, `ui`, `web`) and an aggregate `ci-ok` check; `tailsa-web` is published by
  `web-image.yml` and the logger by `image.yml`, each only for the commits that change it
  (`tesla-logger:sha-<sha>` and `tailsa-web:<sha>` exist only for those commits). Same image
  names, hardening and tags as before.
- The API contract check runs against `server/openapi.json` of the same commit (no more fetch of
  tesla-rs `main`, no copy in Tailsa); a change to it runs the web checks.
- `web.lock` is removed. `deploy/install.sh` no longer pins the UI: like `TESLA_LOGGER_VERSION`,
  `TAILSA_WEB_IMAGE` must be set in `.env` (`ghcr.io/jcollonville/tailsa-web@sha256:<digest>`,
  format checked) before the stack starts.
- `GET /api/openapi.yaml` and `server/openapi.yaml` (hand-written, 15 paths, not kept in sync) are
  removed: `GET /api/openapi.json`, generated from the code, is the only contract. Clients of the
  YAML document must switch to the JSON one.
- Images pinned by digest in `deploy/docker-compose.yml`: `caddy:2`, `postgres:17`, `alpine/socat`.
  `TESLA_LOGGER_VERSION` has no `latest` default any more: set it (e.g. `sha-<full commit sha>`),
  `docker compose` refuses to start without it.
- The Tailsa UI is deployed on its own: the Compose `tailsa` service runs the published
  `ghcr.io/jcollonville/tailsa-web` image pinned by digest (`TAILSA_WEB_IMAGE`), no longer a
  local build from `web.lock` (`deploy/Dockerfile.tailsa`, `deploy/tailsa.Caddyfile` and
  `deploy/check-sidecar.sh` moved to the image, in tailsa-app). The container listens on 8080
  as uid 10001. `web.lock` only records the build tested together with the logger.
- `GET /api/v1/info` reports `api_minor`; `info.version` of `openapi.json` is `<major>.<minor>.0`.

### Security
- The Tailsa image (`docker/Caddyfile` in tailsa-app) sets the security headers the logger used to
  put on the UI (CSP with no inline script or style, `X-Frame-Options`, `nosniff`,
  `Referrer-Policy`, HSTS) and serves hashed assets as immutable and everything else with
  `no-cache`; `docker/check-sidecar.sh` checks them in tailsa-app CI. The image needs `TESLA_DOMAIN`.
- `/auth/callback` is a 200 page with a meta refresh again, not a redirect, so the
  `SameSite=Strict` session cookie is sent on `/auth/callback/complete`.
- A wrong setup code no longer holds the setup lock during its delay.
- Sudo mode is gone: an admin's signed-in session is enough for admin writes (Fleet accounts,
  outbound settings, vehicle deletion, drive purge, Tesla sign-in, users, access, tokens).
  Five actions take the password again in the request (`current_password`): creating an API
  token with the `admin` scope, resetting another account's password or two-factor,
  deleting an account, replacing your own two-factor, and the database backup, now
  `POST /api/v1/system/backup` (the `GET /system/backup` link is removed). Wrong passwords
  count as failed sign-ins (same throttle, `429` when locked) and every check is audited.
- `POST /api/v1/security/sudo` answers `204` and grants nothing; the `sudo` fields stay in
  the responses, deprecated and always false. Both go in a later release.
- Demoting an admin, or resetting an account's password or two-factor, revokes that
  account's API tokens in the same transaction.
- Changes that could remove the last admin lock the admin rows and check again that the
  actor is still an admin.

### Accounts
- Admins (with sudo) manage other accounts: `POST /api/v1/security/users/{id}` changes the role,
  sets a temporary password or resets two-factor authentication (the user is signed out
  everywhere), `POST /api/v1/security/users/{id}/delete` deletes the account. Your own role and
  the last administrator cannot be changed or deleted.
- `GET /api/v1/security` lists, per user, whether two-factor is on, whether the password is
  temporary and which account is yours. Device labels are the raw user agent (empty if none);
  the app words them.

### Remote controls
- `POST /api/v1/vehicles/{id}/commands` sends a signed command through the virtual key: lock,
  unlock, climate on/off, cabin temperature, defrost, steering wheel heater, sentry, frunk,
  trunk, charge port, charge start/stop and limit, vent/close windows, honk, flash lights, wake.
  An owner (vehicle access) or an admin only; a sleeping car is woken first (billable). Refusals
  answer `422` with a code (`key_not_paired`, `busy`, `vehicle_unavailable`, `not_connected`,
  `failed`, `refused: <reason>`); every command is audited (`vehicle.command`).
- `GET /api/v1/vehicles/{id}/controls`: whether commands are available (and why not) and the
  state they act on.
- `GET /api/v1/vehicles/{id}/location`: position, heading, place and written address.
- The summary adds `vin`, `last_30_days`, `totals` (drives, distance, charges, energy added),
  `place.short` (geofence name, or the abbreviated street and town), and in `live`
  `climate_on`, `tyres_bar` and `update_available`.
- tesla-vehicle-command: sentry, windows, charge port, defrost, steering wheel heater, rear
  trunk and frunk.
- Tyre detail (migration `0023`, 14 nullable columns on `vehicle_state`, read from the
  `vehicle_data` poll): the summary's `live.tyres_detail` gives, per wheel, `last_seen_at`,
  `soft_warning` and `hard_warning`, plus `recommended_front_bar` and `recommended_rear_bar`.
  It is `null` until the car reports one; `live.tyres_bar` is unchanged. `GET
  /vehicles/{id}/state` carries the same columns. The telemetry subscription is unchanged.

### Fixes
- The telemetry subscription now includes `Version` (installed firmware, re-sent
  every 15 minutes). `software_version` was only updated from a `vehicle_data`
  poll (`vehicle_state.car_version`), and those polls are skipped while telemetry
  is fresh, so a version installed during sleep never appeared.
- Vehicle controls follow the car whatever app changed them. The telemetry subscription adds
  `HvacPower`, `Locked`, `SentryMode`, `DoorState`, the four windows, `PreconditioningEnabled`
  and `BatteryHeaterOn` (5 s, no deadband, re-sent every 15 minutes); an installed config
  without them is pushed again. `SentryMode` is decoded as an enum (it read as unknown).
  Each control keeps the car's time of its last reading (migration `0024`, 19 nullable
  `<field>_seen_at` columns on `vehicle_state`): an older reading, such as a late telemetry
  frame, no longer replaces a newer one. A command's effect (now also windows, frunk and
  trunk) is pushed on the WebSocket and MQTT as well as stored, then the car is read back
  about 10 s and 30 s later (two `vehicle_data` per command, a burst counts once). A car that
  falls asleep shows climate off. While climate or preconditioning is on and unconfirmed for
  10 minutes, the poller reads the car again (never waking it).
- `GET /vehicles/{id}/controls` and the summary's `live` add `age_s`: seconds since the car
  confirmed each control, `null` when it never did (an assumed value after a command).

### Security
- Refreshing the Fleet token and resending the telemetry configuration need an admin.
  Erasing the Fleet tokens (`POST /api/v1/connection/disconnect`) and linking a Tesla
  account (`/auth/login`) need an admin in sudo mode; an admin without sudo is sent to
  `/security#sudo`. The connection guide no longer offers these actions to other users.
- Changing `MQTT_HOST`, `MQTT_PORT` or `NOMINATIM_URL` from the API needs sudo, and the
  new value is written to the audit log. `GET /api/v1/settings` marks these keys `sudo`.
- `/api/v1/ws` checks its session or API token again every 30 s and closes (1008) once it
  is revoked, expired, idle or signed out.
- The telemetry listener has a handshake deadline (`TELEMETRY_HANDSHAKE_TIMEOUT_SECS`,
  10 s), an idle close with keepalive pings (`TELEMETRY_IDLE_TIMEOUT_SECS`, 300 s) and a
  connection limit (`TELEMETRY_MAX_CONNECTIONS`, 128). The compose `telemetry-port`
  relay is capped with `max-children=128`.

### Development
- `dev/up.sh` starts Postgres (Docker or an existing one), the server and the Tailsa
  web app (Vite or a build) with every port and path set at the top of the script;
  `dev/seed.sh` fills the database with two cars, months of drives, charges and
  positions, places and two ready-to-use users. See `dev/README.md`.

### API
- **API version 2 (breaking).** JSON responses carry values and stable codes, never
  sentences: the vehicle summary, list totals, split candidates, settings, system facts,
  the Tesla connection guide, wheel choices, the mini-map and telemetry notices. Tailsa
  words them in the user's language (French or English). Refusals (422) are short English
  messages. Clients written against version 1 must be updated; paths stay `/api/v1/…`.
- Vehicles without a name are shown as `Tesla <id>` where the server needs a name.

### Language
- Nothing the server writes is French-only any more. Push notifications follow
  `NOTIFY_LANGUAGE` (`en` by default, or `fr`). The `fill-elevation` report and the
  documentation are in English.

### Interface
- Tailsa follows the system language (French or English, overridable in Settings), with
  a Tesla-style design, light and dark themes, and back links to the parent page.
- tesla-logger no longer serves HTML or the Tailsa SPA: it is a pure REST (and OAuth /
  tiles / CSV) process. Tailsa is a separate service (`deploy/Dockerfile.tailsa`, Vite in
  `dev/up.sh`). `/debug` is `GET /api/v1/debug` (admins).

### Features
- Push notifications to ntfy or a JSON webhook: charge complete or interrupted, low
  battery, software update, car left unlocked (`NOTIFY_*`, `tesla-logger notify-test`).

### Security
- `X-Forwarded-For` / `X-Forwarded-Proto` are believed only from `TRUSTED_PROXIES`.
- Failed logins slow an account down (at most 60 s) but never lock it.
- Fleet tokens and authenticator secrets are always encrypted; the key is generated on
  first start when `TESLA_TOKEN_ENCRYPTION_KEY` is unset.
- Authenticator secrets no longer depend on `TESLA_CLIENT_SECRET`.
- Compose refuses to start without `POSTGRES_PASSWORD`.
- Images are signed with cosign and carry SBOM and provenance attestations; workflow
  actions are pinned by commit.

### Deployment
- First-run setup: only `DATABASE_URL` is required. While Tesla application settings or
  the first account are missing, the logger exposes `GET`/`POST /api/v1/setup`. Finish the
  wizard in Tailsa with the setup code from the log. Compose serves Tailsa via Caddy in
  front of a dedicated static container (`web.lock` pins that image).
- `deploy/`: Compose with Caddy (automatic HTTPS), daily backups, hardened containers,
  and `install.sh`.
- Images for `linux/arm64` in addition to `linux/amd64`.
- The Tesla private key is generated when missing; `TESLA_PRIVATE_KEY_PATH` and
  `TESLA_TOKEN_STORE_PATH` are optional.
