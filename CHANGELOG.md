# Changelog

Versions follow [Semantic Versioning](https://semver.org). Docker images are tagged
`X.Y.Z`, `X.Y` and `X`; `latest` follows the newest release, `main` the default branch.

## Unreleased

### Features
- Tailsa is the interface: when the image carries it, `/` and the console pages it
  replaces redirect to the same page under `/app` (filters kept). `/debug`, CSV exports
  and Tesla OAuth stay where they are.
- Push notifications to ntfy or a JSON webhook: charge complete or interrupted, low
  battery, software update, car left unlocked (`NOTIFY_*`, `tesla-logger notify-test`).

### Security
- `X-Forwarded-For` / `X-Forwarded-Proto` are believed only from `TRUSTED_PROXIES`.
- Failed logins slow an account down (at most 60 s) but never lock it.
- Fleet tokens and authenticator secrets are always encrypted; the key is generated on
  first start when `TESLA_TOKEN_ENCRYPTION_KEY` is unset.
- Authenticator secrets no longer depend on `TESLA_CLIENT_SECRET`.
- Compose refuses to start without `POSTGRES_PASSWORD`.
- Images are signed with cosign and carry SBOM and provenance attestations; workflow
  actions are pinned by commit.

### Deployment
- First-run setup wizard: only `DATABASE_URL` is required. The Tesla application and
  the first account are entered in the browser, protected by a setup code from the log.
- `deploy/`: Compose with Caddy (automatic HTTPS), daily backups, hardened containers,
  and `install.sh`.
- Images for `linux/arm64` in addition to `linux/amd64`.
- The Tesla private key is generated when missing; `TESLA_PRIVATE_KEY_PATH` and
  `TESLA_TOKEN_STORE_PATH` are optional.
