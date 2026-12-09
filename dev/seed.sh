#!/usr/bin/env bash
# Fill the local database with test data: two cars with months of drives,
# charges and positions, places, and two users ready to sign in.
#
#   dev/up.sh            in one terminal (creates the schema on first start)
#   dev/seed.sh          in another; run it again to start over with fresh data
#
# Every setting below can be overridden from the environment, for example
#   DAYS=30 HOME_LAT=45.764 HOME_LON=4.8357 dev/seed.sh
# It uses the same database settings as dev/up.sh. Only the test data is replaced
# (cars whose VIN starts with DEVSEED, dev places); the users "admin" and "reader"
# get the dev password and new recovery codes.
set -euo pipefail

# --------------------------------------------------------------------------
# Settings
# --------------------------------------------------------------------------
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Database: same defaults as dev/up.sh.
DB_MODE="${DB_MODE:-docker}"
DB_CONTAINER="${DB_CONTAINER:-tailsa-dev-db}"
DB_PORT="${DB_PORT:-55432}"
# Name, role and password match the production schema and existing dev data dirs (set at initdb).
DB_NAME="${DB_NAME:-tesla_logger}"
DB_USER="${DB_USER:-tesla_logger}"
DB_PASSWORD="${DB_PASSWORD:-tesla-logger-dev}"
DATABASE_URL="${DATABASE_URL:-postgres://${DB_USER}:${DB_PASSWORD}@127.0.0.1:${DB_PORT}/${DB_NAME}}"

# Data set.
DAYS="${DAYS:-180}"                    # days of history before today
HOME_LAT="${HOME_LAT:-48.8566}"        # home position (default: Paris)
HOME_LON="${HOME_LON:-2.3522}"
TIME_ZONE="${TIME_ZONE:-Europe/Paris}" # time zone of the daily routine

# Sign-in. The password is fixed because its hash is precomputed (argon2id, the
# server's parameters); the recovery codes stand in for the authenticator app.
DEV_PASSWORD="tailsa-dev-password"
DEV_PASSWORD_HASH='$argon2id$v=19$m=19456,t=2,p=1$LRPyaB0e6/VVBPBCxeDstw$uzmhGtVowwCQ6Qu2dMWRewENgSVnIxBQ+R+B4AUGcOQ'
RECOVERY_CODES="${RECOVERY_CODES:-dev-code-01,dev-code-02,dev-code-03,dev-code-04,dev-code-05,dev-code-06,dev-code-07,dev-code-08,dev-code-09,dev-code-10}"

# --------------------------------------------------------------------------

log() { printf '\033[1;34m[seed]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[seed] error:\033[0m %s\n' "$*" >&2; exit 1; }

case "$DAYS" in ''|*[!0-9]*) die "DAYS must be a whole number" ;; esac

# psql from the Postgres container when there is one, else a local psql.
if [ "$DB_MODE" = docker ] && command -v docker >/dev/null 2>&1 \
   && docker container inspect "$DB_CONTAINER" >/dev/null 2>&1; then
  psql_run() { docker exec -i "$DB_CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"; }
elif command -v psql >/dev/null 2>&1; then
  psql_run() { psql -X -q -v ON_ERROR_STOP=1 "$DATABASE_URL" "$@"; }
else
  die "no database client: start dev/up.sh (Docker) or install psql"
fi

log "waiting for the schema (start dev/up.sh first)"
for _ in $(seq 1 120); do
  if [ "$(psql_run -Atc "SELECT to_regclass('public.recovery_codes') IS NOT NULL" 2>/dev/null)" = t ]; then
    ready=1
    break
  fi
  sleep 1
done
[ "${ready:-}" = 1 ] || die "the schema is missing: is the server running against ${DATABASE_URL%%@*}@…?"

log "generating ${DAYS} days around ${HOME_LAT}, ${HOME_LON}"
start=$(date +%s)
psql_run \
  -v days="$DAYS" -v lat="$HOME_LAT" -v lon="$HOME_LON" -v tz="$TIME_ZONE" \
  -v pw_hash="$DEV_PASSWORD_HASH" -v codes="$RECOVERY_CODES" \
  < "${ROOT}/dev/seed.sql"
log "done in $(( $(date +%s) - start )) s"

cat <<EOF

  Sign in with  admin  (all cars, administrator)
            or  reader (Orion only, viewer)
  Password:     ${DEV_PASSWORD}
  Second step:  a recovery code, each usable once per seed run:
                ${RECOVERY_CODES//,/ }

  Signed-in sessions survive a new seed; a new seed only resets the codes.

EOF
