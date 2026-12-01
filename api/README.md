`openapi.json` is a copy of `server/openapi.json` from jcollonville/tesla-rs (generated there with utoipa).

- `npm run api:sync -- <git ref>` downloads it from tesla-rs (default `main`).
- `npm run api:generate` regenerates `src/api/schema.d.ts`; CI fails if the committed file differs.
