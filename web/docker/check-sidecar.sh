#!/bin/sh
# Checks the headers and routing of a running tailsa-web container.
# Usage: docker/check-sidecar.sh http://127.0.0.1:8080 tesla.example.com
# The container must run with TESLA_DOMAIN=<domain>. Run it against a candidate before deploying it.
set -eu
base=${1:?base url}
domain=${2:?domain}
fail() { echo "FAIL: $*" >&2; exit 1; }
headers() { curl -sS -D - -o /dev/null "$@" | tr -d '\r'; }
expect() { printf '%s\n' "$1" | grep -qi -- "$2" || fail "$3: missing '$2'"; }

root=$(headers "$base/")
expect "$root" '^HTTP/[0-9.]* 200' 'GET /'
expect "$root" "^content-security-policy: default-src 'self'; script-src 'self'; style-src 'self'" 'CSP'
expect "$root" "connect-src 'self' wss://$domain;" 'CSP websocket'
expect "$root" "frame-ancestors 'none'" 'CSP frame-ancestors'
expect "$root" "object-src 'none'" 'CSP object-src'
expect "$root" '^x-content-type-options: nosniff' 'nosniff'
expect "$root" '^x-frame-options: DENY' 'X-Frame-Options'
expect "$root" '^referrer-policy: same-origin' 'Referrer-Policy'
expect "$root" '^permissions-policy: ' 'Permissions-Policy'
expect "$root" '^strict-transport-security: ' 'HSTS'
expect "$root" '^cache-control: no-cache' 'index cache'
! printf '%s\n' "$root" | grep -qi '^server:' || fail 'Server header must be removed'

expect "$(headers "$base/v/1/drives")" '^HTTP/[0-9.]* 200' 'client route falls back to the index'
expect "$(headers "$base/assets/missing-0123.js")" '^HTTP/[0-9.]* 404' 'missing asset'
asset=$(curl -fsS "$base/" | grep -o '/assets/[^"]*' | head -n 1)
[ -n "$asset" ] || fail 'index.html references no /assets/ file'
assets=$(headers "$base$asset")
expect "$assets" '^HTTP/[0-9.]* 200' 'asset'
expect "$assets" '^cache-control: public, max-age=31536000, immutable' 'asset cache'
expect "$assets" "^content-security-policy: " 'asset CSP'
missing=$(headers "$base/nope.json")
expect "$missing" '^HTTP/[0-9.]* 404' 'missing file with an extension'
version=$(headers "$base/version.json")
expect "$version" '^HTTP/[0-9.]* 200' 'version.json'
expect "$version" '^cache-control: no-cache' 'version.json cache'
echo "sidecar headers and routes OK"
