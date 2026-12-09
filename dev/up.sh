#!/usr/bin/env bash
# Local development: Postgres, the Tailsa server (tailsa-server) and the Tailsa web app.
#
#   dev/up.sh            start everything (Ctrl-C stops the server and the web app)
#   dev/seed.sh          then fill the database with test data (in another terminal)
#
# Every setting below can be overridden from the environment, for example
#   SERVER_PORT=4100 WEB_PORT=5200 dev/up.sh
# Nothing here talks to Tesla: the client ID and secret are placeholders, so the
# Tesla connection page shows the setup steps but cannot sign in.
set -euo pipefail

# --------------------------------------------------------------------------
# Settings
# --------------------------------------------------------------------------
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Database. DB_MODE=docker starts a Postgres container; DB_MODE=external uses
# DATABASE_URL as given (a Postgres you already run).
DB_MODE="${DB_MODE:-docker}"
DB_IMAGE="${DB_IMAGE:-postgres:17}"
DB_CONTAINER="${DB_CONTAINER:-tailsa-dev-db}"
DB_PORT="${DB_PORT:-55432}"
# Name, role and password match the production schema and existing dev data dirs (set at initdb).
DB_NAME="${DB_NAME:-tesla_logger}"
DB_USER="${DB_USER:-tesla_logger}"
DB_PASSWORD="${DB_PASSWORD:-tesla-logger-dev}"
DATABASE_URL="${DATABASE_URL:-postgres://${DB_USER}:${DB_PASSWORD}@127.0.0.1:${DB_PORT}/${DB_NAME}}"
# Stop the Postgres container when this script exits (its data stays in DATA_DIR).
STOP_DB_ON_EXIT="${STOP_DB_ON_EXIT:-false}"

# Server.
SERVER_HOST="${SERVER_HOST:-127.0.0.1}"
SERVER_PORT="${SERVER_PORT:-4000}"
CARGO_PROFILE="${CARGO_PROFILE:-dev}"          # dev or release
RUST_LOG="${RUST_LOG:-info,tailsa_server=debug}"

# Web app. FRONT_MODE=vite runs the Vite dev server (hot reload) in front of the
# server; FRONT_MODE=dist builds Tailsa and lets the server serve it; FRONT_MODE=none
# starts the server only.
FRONT_MODE="${FRONT_MODE:-vite}"
TAILSA_DIR="${TAILSA_DIR:-${ROOT}/web}"
# Use "localhost": browsers accept the server's Secure cookies there over plain HTTP.
WEB_HOST="${WEB_HOST:-localhost}"
WEB_PORT="${WEB_PORT:-5173}"

# Local files: database volume, keys, logs.
DATA_DIR="${DATA_DIR:-${ROOT}/.dev}"

# Password of the first admin when the database is empty (user "admin"). dev/seed.sh
# replaces it with its own password and recovery codes.
ADMIN_PASSWORD="${ADMIN_PASSWORD:-tailsa-dev-password}"

# Optional features, off by default so nothing leaves the machine but map tiles.
CAR_RENDERS_ENABLED="${CAR_RENDERS_ENABLED:-false}"   # official car pictures from Tesla
NOMINATIM_ENABLED="${NOMINATIM_ENABLED:-false}"       # reverse geocoding
TILE_UPSTREAM="${TILE_UPSTREAM:-}"                    # empty = default basemap, "off" = none
TIME_ZONE="${TIME_ZONE:-Europe/Paris}"

# --------------------------------------------------------------------------

log() { printf '\033[1;34m[dev]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[dev] error:\033[0m %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required${2:+ ($2)}"; }

need cargo "https://rustup.rs"
need curl
case "$FRONT_MODE" in
  vite|dist) need npm "Node.js 22 or newer" ;;
  none) ;;
  *) die "FRONT_MODE must be vite, dist or none" ;;
esac
case "$DB_MODE" in
  docker) need docker ;;
  external) ;;
  *) die "DB_MODE must be docker or external" ;;
esac
if [ "$FRONT_MODE" != none ] && [ ! -f "${TAILSA_DIR}/package.json" ]; then
  die "Tailsa not found in ${TAILSA_DIR} (web/ of this repository, or set TAILSA_DIR)"
fi

mkdir -p "${DATA_DIR}/logs" "${DATA_DIR}/data"
PIDS=()

cleanup() {
  trap - INT TERM EXIT
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  if [ "$DB_MODE" = docker ] && [ "$STOP_DB_ON_EXIT" = true ]; then
    log "stopping ${DB_CONTAINER}"
    docker stop "$DB_CONTAINER" >/dev/null || true
  fi
  log "stopped"
}
trap cleanup INT TERM EXIT

# --- Database ---------------------------------------------------------------
if [ "$DB_MODE" = docker ]; then
  if docker container inspect "$DB_CONTAINER" >/dev/null 2>&1; then
    if [ "$(docker container inspect -f '{{.State.Running}}' "$DB_CONTAINER")" != true ]; then
      log "starting Postgres container ${DB_CONTAINER}"
      docker start "$DB_CONTAINER" >/dev/null
    else
      log "Postgres container ${DB_CONTAINER} already running"
    fi
  else
    log "creating Postgres container ${DB_CONTAINER} (${DB_IMAGE}, port ${DB_PORT})"
    docker run -d --name "$DB_CONTAINER" \
      -e POSTGRES_USER="$DB_USER" -e POSTGRES_PASSWORD="$DB_PASSWORD" -e POSTGRES_DB="$DB_NAME" \
      -p "127.0.0.1:${DB_PORT}:5432" \
      -v "${DATA_DIR}/pgdata:/var/lib/postgresql/data" \
      "$DB_IMAGE" >/dev/null
  fi
  log "waiting for Postgres"
  for _ in $(seq 1 60); do
    docker exec "$DB_CONTAINER" pg_isready -q -U "$DB_USER" -d "$DB_NAME" && break
    sleep 1
  done
  docker exec "$DB_CONTAINER" pg_isready -q -U "$DB_USER" -d "$DB_NAME" || die "Postgres did not start (docker logs ${DB_CONTAINER})"
else
  log "using the external database ${DATABASE_URL%%@*}@…"
fi

# --- Web app (dist mode builds first, so the server serves it) ---------------
if [ "$FRONT_MODE" != none ] && [ ! -d "${TAILSA_DIR}/node_modules" ]; then
  log "installing Tailsa dependencies (npm ci)"
  (cd "$TAILSA_DIR" && npm ci --no-audit --no-fund)
fi
WEB_DIR=""
if [ "$FRONT_MODE" = dist ]; then
  log "building Tailsa"
  (cd "$TAILSA_DIR" && npm run build)
  WEB_DIR="${TAILSA_DIR}/dist"
fi

# --- Server -----------------------------------------------------------------
if [ "$FRONT_MODE" = vite ]; then
  PUBLIC_URL="http://${WEB_HOST}:${WEB_PORT}"
else
  PUBLIC_URL="http://localhost:${SERVER_PORT}"
fi

log "building the server (${CARGO_PROFILE})"
if [ "$CARGO_PROFILE" = release ]; then
  (cd "$ROOT" && cargo build -q --release -p tailsa-server)
  BIN="${ROOT}/target/release/tailsa-server"
else
  (cd "$ROOT" && cargo build -q -p tailsa-server)
  BIN="${ROOT}/target/debug/tailsa-server"
fi

export DATABASE_URL RUST_LOG CAR_RENDERS_ENABLED NOMINATIM_ENABLED
export TAILSA_ENV_FILE="${DATA_DIR}/no-such.env"   # ignore any .env in the tree
export TESLA_DOMAIN="localhost"
export TESLA_FLEET_AUDIENCE="https://fleet-api.prd.eu.vn.cloud.tesla.com"
export TESLA_CLIENT_ID="dev-client-id"
export TESLA_CLIENT_SECRET="dev-client-secret"
export TESLA_PUBLIC_BASE_URL="$PUBLIC_URL"
export TESLA_LISTEN_ADDR="${SERVER_HOST}:${SERVER_PORT}"
export TESLA_PRIVATE_KEY_PATH="${DATA_DIR}/data/private-key.pem"
export TESLA_TOKEN_STORE_PATH="${DATA_DIR}/data/tokens.json"
export TAILSA_ADMIN_PASSWORD="$ADMIN_PASSWORD"
export TESLA_TIMEZONE="$TIME_ZONE"
export MQTT_ENABLED=false TELEMETRY_ENABLED=false
export TOTP_REQUIRED="${TOTP_REQUIRED:-false}"
[ -n "$TILE_UPSTREAM" ] && export TILE_UPSTREAM
log "starting the server on ${SERVER_HOST}:${SERVER_PORT} (log: ${DATA_DIR}/logs/server.log)"
"$BIN" serve > >(tee "${DATA_DIR}/logs/server.log" | sed -u 's/^/[server] /') 2>&1 &
PIDS+=($!)

for _ in $(seq 1 90); do
  curl -fsS "http://${SERVER_HOST}:${SERVER_PORT}/healthz" >/dev/null 2>&1 && break
  kill -0 "${PIDS[0]}" 2>/dev/null || die "the server stopped (see ${DATA_DIR}/logs/server.log)"
  sleep 1
done
curl -fsS "http://${SERVER_HOST}:${SERVER_PORT}/healthz" >/dev/null 2>&1 || die "the server did not answer on /healthz"

# --- Vite ---------------------------------------------------------------------
if [ "$FRONT_MODE" = vite ]; then
  log "starting Vite on ${WEB_HOST}:${WEB_PORT} (log: ${DATA_DIR}/logs/web.log)"
  (cd "$TAILSA_DIR" && TAILSA_DEV_SERVER="http://${SERVER_HOST}:${SERVER_PORT}" \
    exec ./node_modules/.bin/vite --host "$WEB_HOST" --port "$WEB_PORT" --strictPort) \
    > >(tee "${DATA_DIR}/logs/web.log" | sed -u 's/^/[web] /') 2>&1 &
  PIDS+=($!)
fi

cat <<EOF

  Tailsa:     ${PUBLIC_URL}
  API:        http://${SERVER_HOST}:${SERVER_PORT}/api/v1
  Database:   ${DATABASE_URL}
  Fill it:    dev/seed.sh   (sign-in details are printed at the end)

  Ctrl-C stops the server and the web app.

EOF

# Stop everything as soon as one process ends (portable: macOS ships bash 3.2).
while :; do
  for pid in "${PIDS[@]}"; do
    kill -0 "$pid" 2>/dev/null || exit 0
  done
  sleep 1
done
