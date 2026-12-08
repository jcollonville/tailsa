#!/bin/sh
# Tailsa installer: asks a few questions, writes .env with generated secrets,
# then pulls and starts the stack. Safe to run again: an existing .env is kept.
#
#   curl -fsSLO https://raw.githubusercontent.com/jcollonville/tailsa/main/deploy/install.sh
#   sh install.sh
set -eu

REPO_RAW="${TAILSA_RAW:-${TESLA_LOGGER_RAW:-https://raw.githubusercontent.com/jcollonville/tailsa/main/deploy}}"
DIR="${TAILSA_INSTALL_DIR:-${TESLA_LOGGER_DIR:-$(pwd)}}"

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

for f in docker-compose.yml Caddyfile; do
    if [ ! -f "$f" ]; then
        say "downloading $f"
        curl -fsSL "$REPO_RAW/$f" -o "$f" || die "could not download $f"
    fi
done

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
# Required: the server image ghcr.io/jcollonville/tailsa-server, e.g. sha-<full commit sha>
# (see the image workflow) or sha256:<digest>. No default: an unpinned `latest` is never chosen for you.
TAILSA_SERVER_VERSION=
# Required: the Tailsa UI image pinned by digest, ghcr.io/jcollonville/tailsa-web@sha256:<64 hex>
# (the "web image" workflow writes it in its run summary). A front release changes only this line.
TAILSA_WEB_IMAGE=
BACKUP_KEEP_DAYS=14
ENV
fi

mkdir -p backups
chmod 700 backups

# TESLA_LOGGER_VERSION is the former name, still accepted.
grep -Eq '^(TAILSA_SERVER_VERSION|TESLA_LOGGER_VERSION)=.+' .env \
    || die "set TAILSA_SERVER_VERSION in .env (e.g. sha-<full commit sha>); there is no default"
grep -Eq '^TAILSA_WEB_IMAGE=ghcr\.io/jcollonville/tailsa-web@sha256:[0-9a-f]{64}$' .env \
    || die "set TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web@sha256:<digest> in .env (digest from the web image workflow summary, or: docker buildx imagetools inspect ghcr.io/jcollonville/tailsa-web:main); there is no default"

say "starting Tailsa…"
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
