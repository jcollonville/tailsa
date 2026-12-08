# syntax=docker/dockerfile:1
# Standalone, hardened static server for the Tailsa build (`dist/`): deploy it as is,
# pinned by digest. Build `dist/` first (`npm ci && npm run build`).
# Serves :8080 as uid 10001. Run it with `--read-only --cap-drop ALL --tmpfs /tmp`
# and TESLA_DOMAIN=<public host name>. Files only, no RUN: one build serves every platform.
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
ENV XDG_DATA_HOME=/tmp XDG_CONFIG_HOME=/tmp
COPY --chmod=0555 docker/entrypoint.sh /usr/local/bin/tailsa-entrypoint
COPY --chmod=0444 docker/Caddyfile /etc/caddy/Caddyfile
COPY dist/ /srv/
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
	CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/version.json"]
ENTRYPOINT ["/usr/local/bin/tailsa-entrypoint"]
