#!/bin/sh
# Tests for deploy/check-env.sh (run by CI: sh deploy/check-env.test.sh).
set -u
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
check="$here/check-env.sh"
D=$(printf 'a%.0s' $(seq 64))
SHA=768be85aab850a1c40835be3b176edc79da14a63
fails=0
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# run <name> <expect: ok|fail> <extra expect in output or -> <.env content>
run() {
    name=$1 expect=$2 needle=$3
    printf '%s\n' "$4" > "$tmp/.env"
    out=$(sh "$check" "$tmp/.env" 2>&1); rc=$?
    if [ "$expect" = ok ] && [ $rc -ne 0 ]; then echo "FAIL $name: exit $rc: $out"; fails=$((fails + 1)); return; fi
    if [ "$expect" = fail ] && [ $rc -eq 0 ]; then echo "FAIL $name: accepted: $out"; fails=$((fails + 1)); return; fi
    if [ "$needle" != - ] && ! printf '%s\n' "$out" | grep -qF -- "$needle"; then
        echo "FAIL $name: output lacks '$needle': $out"; fails=$((fails + 1)); return
    fi
    echo "ok   $name"
}

run server-latest-web-latest ok "moving tag" \
    "TAILSA_SERVER_VERSION=latest
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest"
run pinned-by-digest ok - \
    "TAILSA_SERVER_VERSION=sha-$SHA@sha256:$D
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web@sha256:$D"
run server-sha-tag ok - \
    "TAILSA_SERVER_VERSION=sha-$SHA
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:$SHA"
run quoted-values ok - \
    "TAILSA_SERVER_VERSION=\"latest\"
TAILSA_WEB_IMAGE='ghcr.io/jcollonville/tailsa-web:latest'"
run tag-with-digest-is-not-moving ok - \
    "TAILSA_SERVER_VERSION=latest@sha256:$D
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest@sha256:$D"
run missing-server fail "TAILSA_SERVER_VERSION" \
    "TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest"
run missing-web fail "TAILSA_WEB_IMAGE" \
    "TAILSA_SERVER_VERSION=latest"
run old-key-present fail "TESLA_LOGGER_VERSION" \
    "TESLA_LOGGER_VERSION=sha-old
TAILSA_SERVER_VERSION=latest
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest"
run server-bare-digest fail "sha-<sha>@sha256" \
    "TAILSA_SERVER_VERSION=sha256:$D
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest"
run server-at-digest fail - \
    "TAILSA_SERVER_VERSION=@sha256:$D
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest"
run server-space fail - \
    "TAILSA_SERVER_VERSION=lat est
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web:latest"
run web-without-tag-or-digest fail - \
    "TAILSA_SERVER_VERSION=latest
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web"
run web-other-image fail - \
    "TAILSA_SERVER_VERSION=latest
TAILSA_WEB_IMAGE=ghcr.io/evil/tailsa-web:latest"
run web-short-digest fail - \
    "TAILSA_SERVER_VERSION=latest
TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web@sha256:abc"

# A pinned configuration prints no moving-tag note.
printf '%s\n' "TAILSA_SERVER_VERSION=sha-$SHA@sha256:$D" "TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web@sha256:$D" > "$tmp/.env"
if sh "$check" "$tmp/.env" 2>&1 | grep -q 'moving tag'; then echo "FAIL pinned-note"; fails=$((fails + 1)); else echo "ok   pinned-note"; fi

[ "$fails" -eq 0 ] || { echo "$fails failure(s)"; exit 1; }
echo "all ok"
