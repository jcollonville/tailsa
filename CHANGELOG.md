# Changelog

Versions follow [Semantic Versioning](https://semver.org). Docker images are tagged
`X.Y.Z`, `X.Y` and `X`; `latest` follows the newest release, `main` the default branch.

## Unreleased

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
