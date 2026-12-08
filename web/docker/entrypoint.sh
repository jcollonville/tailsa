#!/bin/sh
# Refuses to start without a plain host name: it goes into the Content-Security-Policy.
set -eu
case ${TESLA_DOMAIN:-} in
	''|*[!A-Za-z0-9.:-]*|.*|-*|*..*)
		echo "tailsa: set TESLA_DOMAIN to the public host name (e.g. tesla.example.com), without scheme or path" >&2
		exit 64 ;;
esac
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
