#!/usr/bin/env bash
# Mirror .github/workflows/ci.yml (same commands, no GitHub annotations).
#
#   dev/check.sh
#   dev/check.sh --skip-docker
#   dev/check.sh --skip-msrv
#   dev/check.sh --skip-ui
#
# tesla-logger database tests need DATABASE_URL and a role that can CREATE
# DATABASE. CI uses postgres://tesla:tesla@localhost:5432/tesla_logger
# (Postgres 17). If it is unset, those tests skip outside CI; this script
# then exits non-zero, because that is weaker than CI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SKIP_DOCKER=0
SKIP_MSRV=0
SKIP_UI=0
for arg in "$@"; do
  case "$arg" in
    --skip-docker) SKIP_DOCKER=1 ;;
    --skip-msrv) SKIP_MSRV=1 ;;
    --skip-ui) SKIP_UI=1 ;;
    -h|--help)
      sed -n '2,16p' "$0"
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
  die "DATABASE_URL is unset; tesla-logger database tests would skip. Export the CI fixture (postgres://tesla:tesla@localhost:5432/tesla_logger) or the dev/up.sh URL (postgres://tesla_logger:tesla-logger-dev@127.0.0.1:55432/tesla_logger)."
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
  step "ui package"
  need npm "Node.js 22 or newer (CI uses 22)"
  (cd ui && npm ci && npm test && npm run build)
  git diff --exit-code -- ui/dist
else
  step "ui package (skipped)"
fi

# --- supply-chain -----------------------------------------------------------
step "cargo-deny and cargo-audit"
need cargo-deny "cargo install cargo-deny --locked"
need cargo-audit "cargo install cargo-audit --locked"
cargo deny check
cargo audit

# --- docker (CI job: push: false) ------------------------------------------
if [ "$SKIP_DOCKER" -eq 0 ]; then
  step "server and Tailsa sidecar images build"
  need docker
  pin="$(grep -v '^#' web.lock | tr -d '[:space:]')"
  pin="${pin:-scratch}"
  revision="$(git rev-parse HEAD)"
  if docker buildx version >/dev/null 2>&1; then
    docker buildx build --load -t tesla-logger:ci -f server/Dockerfile \
      --build-arg "TESLA_LOGGER_REVISION=${revision}" .
  else
    docker build -t tesla-logger:ci -f server/Dockerfile \
      --build-arg "TESLA_LOGGER_REVISION=${revision}" .
  fi
  docker run --rm --entrypoint /bin/sh tesla-logger:ci -c '! test -e /usr/share/tailsa/web'
  if [ "$pin" != "scratch" ]; then
    if docker buildx version >/dev/null 2>&1; then
      docker buildx build --load -t tesla-logger-tailsa:ci -f deploy/Dockerfile.tailsa \
        --build-arg "TAILSA_WEB_IMAGE=${pin}" deploy
    else
      docker build -t tesla-logger-tailsa:ci -f deploy/Dockerfile.tailsa \
        --build-arg "TAILSA_WEB_IMAGE=${pin}" deploy
    fi
    docker run --rm --entrypoint /bin/sh tesla-logger-tailsa:ci -c 'test -f /srv/index.html && cat /srv/version.json'
  fi
else
  step "server image builds (skipped)"
fi

printf '\n\033[1;32m[check] all requested jobs passed\033[0m\n'
