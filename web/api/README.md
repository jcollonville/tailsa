`openapi.json` is a copy of `server/openapi.json` from jcollonville/tesla-rs (generated there with utoipa). Its `info.version` is `<API major>.<API minor>.0`, the version the logger reports as `api_version` and `api_minor` in `/api/v1/info`.

- `npm run api:sync -- <git ref>` downloads it from tesla-rs (default `main`).
- `npm run api:generate` regenerates `src/api/schema.d.ts`; CI fails if the committed file differs.

## Versions and the contract check

- `src/api/version.ts`: `API_VERSION` (major this build speaks) and `API_MINOR` (oldest additive revision it works with; raise it in the change that starts using something new).
- At runtime, `/api/v1/info` is read at start: another major stops the app (it cannot work), a logger older than `API_MINOR` only shows a warning banner.
- CI job `contract` (`.github/workflows/contract.yml`, also daily): fetches tesla-rs `main`'s `server/openapi.json`, checks its major and minor against `version.ts`, regenerates the types from it, then runs `typecheck` and `test`. It goes red when the logger broke something Tailsa uses, or when Tailsa needs something the logger has not got on `main` yet: merge and deploy the back first, then the front.
