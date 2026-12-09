# Deploying Tailsa

This folder is the production setup: the Tailsa server and web app, Postgres 17, Caddy for automatic
HTTPS, and daily backups. Images are published for `linux/amd64` and `linux/arm64`
(Raspberry Pi 4/5, ARM NAS), signed with cosign.

## Before you start

1. **A domain name** pointing at the server (an `A`/`AAAA` record), with ports **80**
   and **443** open from the internet. Tesla's servers fetch your public key from
   `https://<domain>/.well-known/...` and Let's Encrypt validates the certificate on
   port 80.
   No public IP? Use a Cloudflare Tunnel or Tailscale Funnel to `http://tailsa-server:4000`
   instead of Caddy, and set `TRUSTED_PROXIES` to the tunnel container's network.
2. **A Tesla developer application** (<https://developer.tesla.com>), for the region of
   your Tesla account. Do not put the word "tesla" in its name. Register
   `https://<domain>/auth/callback` as redirect URI and keep the client ID and secret.
3. **Docker** with the Compose plugin.

## Install

```sh
mkdir tailsa && cd tailsa
curl -fsSLO https://raw.githubusercontent.com/jcollonville/tailsa/main/deploy/install.sh
sh install.sh
```

The script asks for the domain and time zone and generates the other secrets in `.env`
(mode 0600). It then stops until you choose the two image versions, which have no default.
A tag or a digest, as you prefer:

```sh
# server: latest (follows main), sha-<full commit sha>, or pinned: sha-<sha>@sha256:<digest>
TAILSA_SERVER_VERSION=latest
# UI: latest (follows main), :<full commit sha>, or pinned by digest (workflow run summary)
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest
```

`check-env.sh` (called by `install.sh`) checks the format of both values, refuses the former
`TESLA_LOGGER_VERSION`, and prints a note when a moving tag (`latest`, `main`) is used.

Run `sh install.sh` again: it starts the stack and prints a **setup code**. Open `https://<domain>`,
enter the code, then the Tesla application's client ID and secret, and choose your
account. (Lost the code? `docker compose logs tailsa-server | grep setup_code`.)

Then, in the web interface, **Connexion Tesla**: register the application with Tesla,
sign in with your Tesla account, and add the virtual key to each car (QR code).

The Tesla private key (`private-key.pem`) and the encryption key for stored tokens
(`secret.key`) are generated in the `logger-data` volume on first start.

## Update

```sh
docker compose pull && docker compose up -d
```

The Tailsa UI (`web/` in this repository) is a separate image, chosen in `.env` with
`TAILSA_WEB_IMAGE` (a tag such as `ghcr.io/jcollonville/tailsa-web:latest`, or a digest). Both images are published
from this repository, each only by the commits that change it. A front-only release never touches the server:

```sh
# pinned: set the new digest in .env, then
docker compose pull tailsa-web && docker compose up -d tailsa-web
# moving tag (latest): nothing to change in .env
docker compose pull tailsa-web && docker compose up -d tailsa-web
# rollback: put the previous digest (or sha tag) back and run the same two commands
```

When a change touches both, update `TAILSA_SERVER_VERSION` first (backward compatible API), then the UI.
`GET /api/v1/info` reports `api_version` and `api_minor`; Tailsa warns when the server is older than it expects.

### Tag or digest

`TAILSA_SERVER_VERSION` and `TAILSA_WEB_IMAGE` are required (no default) and each accepts a tag or
a digest:

| Choice | `TAILSA_SERVER_VERSION` | `TAILSA_WEB_IMAGE` | Update |
| --- | --- | --- | --- |
| Follow `main` | `latest` (or `main`) | `ghcr.io/jcollonville/tailsa-web:latest` | `docker compose pull && docker compose up -d` |
| One commit | `sha-<full commit sha>` | `ghcr.io/jcollonville/tailsa-web:<full commit sha>` | change the value, then pull and up |
| Pinned by digest | `sha-<sha>@sha256:<digest>` | `ghcr.io/jcollonville/tailsa-web@sha256:<digest>` | change the digest, then pull and up |

- `latest` is published on every push to `main` that publishes the image, next to `main` and the
  commit tag. Each image (`image`, `web image`) is published only by the commits that change it,
  so its `latest` is the newest build of that image.
- With `latest`, any `docker compose pull` moves you to the newest build, and a rollback needs the
  previous digest or `sha-` tag. A digest pins exactly one build.
- A bare digest is not valid for the server: `tailsa-server:${TAILSA_SERVER_VERSION}` would become
  `tailsa-server:sha256:…`. Write the tag and the digest: `sha-<sha>@sha256:<digest>`.
- The former name `TESLA_LOGGER_VERSION` is not read: rename it in an existing `.env`
  (`sh check-env.sh .env` reports it).

The server image is `ghcr.io/jcollonville/tailsa-server` (service `tailsa-server`); the UI image is `ghcr.io/jcollonville/tailsa-web` (service `tailsa-web`). Upgrading an install that still has the services `tesla-logger` and `tailsa`: download the new `docker-compose.yml` **and** `Caddyfile` together, rename `TESLA_LOGGER_VERSION` to `TAILSA_SERVER_VERSION` in `.env`, then `docker compose up -d --remove-orphans` from the same directory (the project name, hence the volume names, does not change; the old containers are removed). The `caddy`, `postgres` and `alpine/socat` images are pinned by digest in `docker-compose.yml` (the tag they came from is in the comment above each line); update a pin deliberately, in a PR. To verify an image:

```sh
cosign verify ghcr.io/jcollonville/tailsa-server:latest \
  --certificate-identity-regexp '^https://github.com/jcollonville/(tailsa|tesla-rs)/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Backups and restore

The `backup` service writes `backups/tesla_logger-<UTC time>.dump` (database name) every day
(`BACKUP_INTERVAL_SECS`), keeps `BACKUP_KEEP_DAYS` days (default 14), and copies
`secret.key` and `private-key.pem` next to the dumps. Copy `backups/` off the machine.
**Without `secret.key` the stored Tesla tokens cannot be read** (you would sign in with
Tesla again); without `private-key.pem` every car must pair a new virtual key.

Restore on a fresh install:

```sh
docker compose up -d postgres
docker compose run --rm -T backup \
  'pg_restore --clean --if-exists --no-owner -d tesla_logger /backups/tesla_logger-XXXX.dump'
docker compose run --rm --user 0 -v "$PWD/backups:/restore:ro" --entrypoint sh tailsa-server \
  -c 'cp /restore/secret.key /restore/private-key.pem /data/ && chown 10001:10001 /data/secret.key /data/private-key.pem && chmod 600 /data/secret.key /data/private-key.pem'
docker compose up -d
```

## Fleet Telemetry (optional)

Telemetry is mutual TLS: the car connects straight to port 4443, not through Caddy.
Put the receiver certificate chain and key in `certs/`, mount it on `tailsa-server`
(`./certs:/certs:ro`), set `TELEMETRY_ENABLED=true`, `TELEMETRY_CERT_PATH=/certs/telemetry.pem`,
`TELEMETRY_KEY_PATH=/certs/telemetry.key` and `TELEMETRY_HOSTNAME=<domain>` in `.env`,
then `docker compose --profile telemetry up -d`.

## Security notes

* Only Caddy is published. Postgres, the logger's port 4000 and the UI container (8080, uid 10001, read-only, no capability) stay on the Compose network.
* The logger runs as uid 10001 with a read-only root file system, no capabilities and
  `no-new-privileges`.
* `X-Forwarded-*` headers are believed only from `TRUSTED_PROXIES` (`private` here, i.e.
  the Compose network).
