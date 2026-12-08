#!/usr/bin/env bash
# Mirror .github/workflows/ci.yml (same commands, no GitHub annotations).
#
#   dev/check.sh
#   dev/check.sh --skip-docker
#   dev/check.sh --skip-msrv
#   dev/check.sh --skip-ha     (--skip-ui: former name)
#   dev/check.sh --skip-web
#
# tailsa-server database tests need DATABASE_URL and a role that can CREATE
# DATABASE. CI uses postgres://tesla:tesla@localhost:5432/tesla_logger
# (Postgres 17). If it is unset, those tests skip outside CI; this script
# then exits non-zero, because that is weaker than CI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SKIP_DOCKER=0
SKIP_MSRV=0
SKIP_UI=0
SKIP_WEB=0
for arg in "$@"; do
  case "$arg" in
    --skip-docker) SKIP_DOCKER=1 ;;
    --skip-msrv) SKIP_MSRV=1 ;;
    --skip-ha|--skip-ui) SKIP_UI=1 ;;
    --skip-web) SKIP_WEB=1 ;;
    -h|--help)
      sed -n '2,17p' "$0"
      exit 0
      ;;
    *)
      printf 'unknown option: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

step() { printf '\n\033[1;34m== %s ==\033[0m\n' "$*"; }
die() { printf '\033[1;31m[check] error:\033[0m %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required${2:+ ($2)}"; }

need cargo
need rustc

if [ -z "${DATABASE_URL:-}" ]; then
  die "DATABASE_URL is unset; tailsa-server database tests would skip. Export the CI fixture (postgres://tesla:tesla@localhost:5432/tesla_logger) or the dev/up.sh URL (postgres://tesla_logger:tesla-logger-dev@127.0.0.1:55432/tesla_logger)."
fi

# --- fmt, clippy, test, docs ------------------------------------------------
step "cargo fmt"
cargo fmt --all --check

step "cargo clippy"
cargo clippy --workspace --all-targets --locked -- -D warnings

step "cargo test"
cargo test --workspace --all-targets --locked

step "cargo doc"
RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps --locked

# --- msrv -------------------------------------------------------------------
if [ "$SKIP_MSRV" -eq 0 ]; then
  step "msrv 1.88"
  if ! rustup run 1.88.0 rustc --version >/dev/null 2>&1; then
    rustup toolchain install 1.88.0 --profile minimal
  fi
  cargo +1.88.0 check --workspace --all-targets --locked
else
  step "msrv 1.88 (skipped)"
fi

# --- ui ---------------------------------------------------------------------
if [ "$SKIP_UI" -eq 0 ]; then
  step "ha package"
  need npm "Node.js 22 or newer (CI uses 22)"
  (cd ha && npm ci && npm test && npm run build)
  git diff --exit-code -- ha/dist
else
  step "ha package (skipped)"
fi

# --- web (Tailsa) -----------------------------------------------------------
if [ "$SKIP_WEB" -eq 0 ]; then
  step "web: contract, lint, typecheck, test, build"
  need npm "Node.js 22 or newer (CI uses 24)"
  (cd web && npm ci && npm run api:check && npm run lint && npm run typecheck && npm test && npm run build \
    && npm audit --omit=dev --audit-level=high)
else
  step "web (skipped)"
fi

# --- supply-chain -----------------------------------------------------------
step "cargo-deny and cargo-audit"
need cargo-deny "cargo install cargo-deny --locked"
need cargo-audit "cargo install cargo-audit --locked"
cargo deny check
cargo audit

# --- docker (CI job: push: false) ------------------------------------------
if [ "$SKIP_DOCKER" -eq 0 ]; then
  step "server image build and compose"
  need docker
  revision="$(git rev-parse HEAD)"
  if docker buildx version >/dev/null 2>&1; then
    docker buildx build --load -t tailsa-server:ci -f server/Dockerfile \
      --build-arg "TESLA_LOGGER_REVISION=${revision}" .
  else
    docker build -t tailsa-server:ci -f server/Dockerfile \
      --build-arg "TESLA_LOGGER_REVISION=${revision}" .
  fi
  docker run --rm --entrypoint /bin/sh tailsa-server:ci -c '! test -e /usr/share/tailsa/web'
  pin="ghcr.io/jcollonville/tailsa-web@sha256:$(printf '0%.0s' $(seq 64))"
  dir="$(mktemp -d)"; cp deploy/docker-compose.yml "$dir"; : > "$dir/.env"
  ! TESLA_DOMAIN=tesla.example.com POSTGRES_PASSWORD=ci docker compose -f "$dir/docker-compose.yml" config -q 2>/dev/null
  TESLA_DOMAIN=tesla.example.com POSTGRES_PASSWORD=ci TAILSA_WEB_IMAGE="$pin" TAILSA_SERVER_VERSION=sha-ci \
    docker compose -f "$dir/docker-compose.yml" config -q
  rm -rf "$dir"
  sh -n deploy/install.sh
  if [ "$SKIP_WEB" -eq 0 ]; then
    step "tailsa-web image"
    docker build -t tailsa-web:ci web
    test "$(docker run --rm --entrypoint id tailsa-web:ci -u)" = 10001
    cid="$(docker run -d --rm -p 127.0.0.1:18080:8080 -e TESLA_DOMAIN=tesla.example.com \
      --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:size=16m tailsa-web:ci)"
    for _ in $(seq 1 20); do curl -fs -o /dev/null http://127.0.0.1:18080/ && break; sleep 1; done
    web/docker/check-sidecar.sh http://127.0.0.1:18080 tesla.example.com || { docker stop "$cid" >/dev/null; exit 1; }
    docker stop "$cid" >/dev/null
  fi
else
  step "server image builds (skipped)"
fi

printf '\n\033[1;32m[check] all requested jobs passed\033[0m\n'
