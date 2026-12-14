# Deploying Tailsa

This folder is the production setup: the Tailsa server and web app, Postgres 17, Caddy for automatic
HTTPS, and daily backups. Images are published for `linux/amd64` and `linux/arm64`
(Raspberry Pi 4/5, ARM NAS), signed with cosign.

## Before you start

You need three things; the installer checks each of them and says what to fix:

1. **A Linux machine** (amd64 or arm64: PC, VPS, Raspberry Pi 4/5, NAS) with a terminal.
   Docker is installed by the script if it is missing (official `get.docker.com`, with your consent).
2. **A domain name** pointing at the machine (an `A`/`AAAA` record), with ports **80**
   and **443** reachable from the internet (forwarded by the router at home). Tesla's servers
   fetch your public key from `https://<domain>/.well-known/...` and Let's Encrypt validates
   the certificate on these ports.
3. **A Tesla account** that owns the car. The (free) Tesla developer application is created
   during the installation: the script opens the portal and gives the exact values to enter.

## Install

```sh
mkdir tailsa && cd tailsa
curl -fsSLO https://raw.githubusercontent.com/jcollonville/tailsa/main/deploy/install.sh
sh install.sh
```

The script is a guided setup. It **checks each step before going to the next one**; when a
check fails it explains what to fix and waits (Enter to check again, `q` to quit):

| Step | What happens | Checked by |
| --- | --- | --- |
| 1. Prerequisites | Docker (offers to install it), Compose plugin, curl, Compose files | daemon reachable (falls back to `sudo docker`) |
| 2. Domain | asks the domain name | DNS resolves; compared with this machine's public IPv4 (warning only) |
| 3. Docker project and ports | project name (default `tailsa`, another one proposed if taken); scans the ports in use and chooses the HTTPS mode (below) | name not used by another directory's containers; chosen ports free |
| 4. Configuration | writes `.env` (mode 0600): time zone, generated Postgres password, image versions (`latest` unless `TAILSA_SERVER_VERSION`/`TAILSA_WEB_IMAGE` are set), setup code | `check-env.sh` |
| 5. Start | `docker compose pull` and `up -d` | each container running/healthy, logs shown otherwise |
| 6. HTTPS | Caddy gets the certificate, or the script writes the nginx/Apache site and runs certbot, or waits for your proxy | `https://<domain>/healthz` reaches Tailsa with a valid certificate, Tesla public key served |
| 7. Tesla application | region, then opens developer.tesla.com with the values to enter (allowed origin `https://<domain>`, redirect URI `https://<domain>/auth/callback`, scopes); asks the client ID and secret | Tesla issues a partner token with them |
| 8. Admin account | user name and password (or a generated one); answers the first-run wizard itself | the server leaves setup mode, the script signs in |
| 9. Tesla registration | registers the domain with Tesla (`POST /api/v1/connection/partner`) | Tesla accepts it |
| 10. Tesla sign-in | you click "Connect the Tesla account" on `https://<domain>/connection` (opened for you) | the connection status shows a usable token with every scope |
| 11. Virtual key | shows the `https://tesla.com/_ak/<domain>` link (QR code with `qrencode`) to open on the phone | the key is seen on every car (can be left for later) |

### Ports, project name and an existing web server

Docker names everything after the project name (`COMPOSE_PROJECT_NAME` in `.env`): containers
`<project>-tailsa-server-1`, `<project>-caddy-1`…, volumes `<project>_postgres`… The script proposes
`tailsa` (or `tailsa-2`… when containers or volumes of that name already exist) and keeps the name of
an existing install, whose volumes carry it.

It lists the ports in use (listening sockets and ports published by Docker) and names their owner.
Tesla and Let's Encrypt only use the public ports 80 and 443, so when they are taken it offers:

| Mode (`TAILSA_PROXY`) | When | What the script does |
| --- | --- | --- |
| `caddy` | 80/443 free (default, no question) | Caddy publishes 80/443 and gets/renews the certificate |
| `caddy` on other ports | 80/443 busy here but your router can forward to other ports | asks two free ports (proposed: 8080/8443 or the next free ones); the router forwards public 80/443 to them |
| `nginx` / `apache` | nginx or Apache runs on this host | Tailsa on `127.0.0.1:<free port>` in plain HTTP; writes `/etc/nginx/sites-available/tailsa-<domain>.conf` (or `conf.d/`, or the Apache equivalent: proxy, WebSocket, forwarded headers), enables and tests it, reloads, opens ufw/firewalld if needed (asked), installs certbot and its plugin if missing (asked), runs `certbot --nginx`/`--apache` with HTTP→HTTPS redirect, checks automatic renewal |
| `external` | any other proxy (Traefik, Nginx Proxy Manager, Cloudflare Tunnel, a proxy on another machine) | Tailsa on a local HTTP port; prints what the proxy must do and waits until `https://<domain>` reaches Tailsa |

The host ports are `TAILSA_HTTP_PORT` and `TAILSA_HTTPS_PORT` in `.env` (`[ip:]port`), the Caddy site
`TAILSA_SITE_ADDRESS` (the domain, or `:80` behind a proxy doing TLS) and the proxies Caddy trusts for
`X-Forwarded-*` `TAILSA_CADDY_TRUSTED_PROXIES` (`private_ranges` behind a host proxy). A site file
written by the script carries a "Managed by the Tailsa installer" line; a run again only updates its
port (certbot has edited it), and a file for the domain that the script did not write is never replaced.
Fleet Telemetry's port is `TAILSA_TELEMETRY_PORT` (default 4443).

At the end, everything runs: open `https://<domain>`. Run `sh install.sh` again at any time:
finished steps are detected and skipped, so it resumes an interrupted install or just checks one.
The Tesla client secret and the admin account are stored in the database (the secret encrypted),
not in `.env`.

No public IP? Choose "a reverse proxy I configure myself" and point a Cloudflare Tunnel or
Tailscale Funnel at the local port the script gives.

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
