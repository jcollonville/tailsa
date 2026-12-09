#!/bin/sh
# Checks the image references in a Tailsa .env before `docker compose pull`.
# TAILSA_SERVER_VERSION and TAILSA_WEB_IMAGE take a tag (`latest`, `main`, `sha-<sha>`)
# or a digest (`…@sha256:<64 hex>`); both are accepted. A moving tag gets a note.
#
#   sh check-env.sh [path/to/.env]
set -eu

env_file=${1:-.env}
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
note() { printf 'note: %s\n' "$*"; }

[ -f "$env_file" ] || die "no $env_file"

TAG='[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}'
DIGEST='sha256:[0-9a-f]{64}'
SERVER_REF="^(${TAG})(@${DIGEST})?\$"
WEB_REF="^ghcr\.io/jcollonville/tailsa-web(:${TAG}|@${DIGEST}|:${TAG}@${DIGEST})\$"

# Last assignment wins, like Docker Compose; surrounding quotes are dropped.
value_of() {
    sed -n "s/^$1=//p" "$env_file" | tail -n 1 \
        | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

if grep -Eq '^TESLA_LOGGER_VERSION=' "$env_file"; then
    die "TESLA_LOGGER_VERSION is no longer read: rename it to TAILSA_SERVER_VERSION in $env_file"
fi

server=$(value_of TAILSA_SERVER_VERSION)
web=$(value_of TAILSA_WEB_IMAGE)

[ -n "$server" ] || die "set TAILSA_SERVER_VERSION in $env_file (latest, sha-<full commit sha>, or sha-<sha>@sha256:<digest>)"
[ -n "$web" ] || die "set TAILSA_WEB_IMAGE in $env_file (ghcr.io/jcollonville/tailsa-web:latest or ghcr.io/jcollonville/tailsa-web@sha256:<digest>)"

printf '%s\n' "$server" | grep -Eq "$SERVER_REF" \
    || die "TAILSA_SERVER_VERSION=$server is not an image tag of ghcr.io/jcollonville/tailsa-server; use latest, sha-<full commit sha>, or sha-<sha>@sha256:<digest> (a bare sha256:<digest> is not a tag)"
printf '%s\n' "$web" | grep -Eq "$WEB_REF" \
    || die "TAILSA_WEB_IMAGE=$web is not a reference to ghcr.io/jcollonville/tailsa-web; use ghcr.io/jcollonville/tailsa-web:latest, :<tag> or @sha256:<digest>"

moving() {
    case $1 in
        *@*) return 1 ;;
        latest|main) return 0 ;;
        *) return 1 ;;
    esac
}

web_tag=${web#ghcr.io/jcollonville/tailsa-web}
web_tag=${web_tag#:}
if moving "$server"; then
    note "TAILSA_SERVER_VERSION=$server is a moving tag: docker compose pull && docker compose up -d updates it to the newest main"
fi
if moving "$web_tag"; then
    note "TAILSA_WEB_IMAGE=$web is a moving tag: docker compose pull && docker compose up -d updates it to the newest main"
fi
exit 0
