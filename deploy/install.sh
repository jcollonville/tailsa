#!/bin/sh
# tesla-logger installer: asks a few questions, writes .env with generated secrets,
# then pulls and starts the stack. Safe to run again: an existing .env is kept.
#
#   curl -fsSLO https://raw.githubusercontent.com/jcollonville/tesla-rs/main/deploy/install.sh
#   sh install.sh
set -eu

REPO_RAW="${TESLA_LOGGER_RAW:-https://raw.githubusercontent.com/jcollonville/tesla-rs/main/deploy}"
DIR="${TESLA_LOGGER_DIR:-$(pwd)}"

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Read from the terminal even when the script itself comes from a pipe.
ask() {
    prompt=$1 default=${2:-}
    if [ -n "$default" ]; then printf '%s [%s]: ' "$prompt" "$default" >/dev/tty
    else printf '%s: ' "$prompt" >/dev/tty; fi
    IFS= read -r answer </dev/tty || answer=
    [ -n "$answer" ] || answer=$default
    printf '%s' "$answer"
}

random_hex() {
    if command -v openssl >/dev/null 2>&1; then openssl rand -hex "$1"
    else od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; fi
}

command -v docker >/dev/null 2>&1 || die "Docker is not installed: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is missing (docker compose)"

mkdir -p "$DIR"
cd "$DIR"

ROOT_RAW="${TESLA_LOGGER_ROOT_RAW:-https://raw.githubusercontent.com/jcollonville/tesla-rs/main}"
for f in docker-compose.yml Caddyfile Dockerfile.tailsa tailsa.Caddyfile; do
    if [ ! -f "$f" ]; then
        say "downloading $f"
        curl -fsSL "$REPO_RAW/$f" -o "$f" || die "could not download $f"
    fi
done
if [ ! -f web.lock ]; then
    say "downloading web.lock"
    curl -fsSL "$ROOT_RAW/web.lock" -o web.lock || die "could not download web.lock"
fi

if [ -f .env ]; then
    say ".env already exists: keeping it."
else
    domain=$(ask "Public domain name pointing at this server (e.g. tesla.example.com)")
    case $domain in
        ""|*/*|*:*|*" "*) die "enter a bare host name, without https:// or a path" ;;
    esac
    timezone=$(ask "Time zone for statistics" "${TZ:-Europe/Paris}")
    umask 077
    cat > .env <<ENV
# Written by install.sh. Keep this file private; it holds secrets.
# The Tesla application and the first account are entered in the Tailsa setup wizard.
TESLA_DOMAIN=$domain
TESLA_PUBLIC_BASE_URL=https://$domain
TESLA_TIMEZONE=$timezone
POSTGRES_PASSWORD=$(random_hex 24)
# Pin a release (e.g. 1.0.0) instead of following latest.
TESLA_LOGGER_VERSION=latest
TAILSA_IMAGE=tesla-logger-tailsa:local
BACKUP_KEEP_DAYS=14
ENV
fi

mkdir -p backups
chmod 700 backups

pin=$(grep -v '^#' web.lock | tr -d '[:space:]')
[ -n "$pin" ] || die "web.lock has no Tailsa image pin"
say "building Tailsa UI from $pin…"
docker build -f Dockerfile.tailsa --build-arg "TAILSA_WEB_IMAGE=$pin" -t tesla-logger-tailsa:local .

say "starting tesla-logger…"
docker compose pull
docker compose up -d

domain=$(sed -n 's/^TESLA_DOMAIN=//p' .env)
say ""
say "waiting for the setup code…"
code=""
for _ in $(seq 1 30); do
    code=$(docker compose logs --no-color tesla-logger 2>/dev/null \
        | sed -n 's/.*setup_code=\([0-9A-F-]*\).*/\1/p' | tail -n 1)
    [ -n "$code" ] && break
    if docker compose logs --no-color tesla-logger 2>/dev/null | grep -q "fleet data source"; then break; fi
    sleep 2
done
say ""
if [ -n "$code" ]; then
    say "Open https://$domain and enter the setup code: $code"
    say "The wizard asks for your Tesla application (https://developer.tesla.com,"
    say "redirect URI https://$domain/auth/callback) and creates your account."
else
    say "Open https://$domain to sign in."
fi
say "Backups are written daily to $DIR/backups."
