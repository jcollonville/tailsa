# Tailsa

Web and mobile interface for the self-hosted [tesla-rs](https://github.com/jcollonville/tesla-rs) logger (formerly "Tesla Logger" console).

Tailsa is a Lit + TypeScript single-page app. Its build is published as a standalone, hardened
static server image (`ghcr.io/jcollonville/tailsa-web`, Caddy, uid 10001, port 8080) that is
deployed on its own, pinned by digest: a front release never rebuilds the logger.

```sh
# candidate check, then deploy (TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web@sha256:<digest>)
docker run -d --rm --name tailsa-try -p 127.0.0.1:8080:8080 -e TESLA_DOMAIN=<domain> --read-only --cap-drop ALL --tmpfs /tmp "$TAILSA_WEB_IMAGE"
docker/check-sidecar.sh http://127.0.0.1:8080 <domain>; docker stop tailsa-try
```

`TESLA_DOMAIN` (public host name, validated at start) is the origin of the live WebSocket in the
Content-Security-Policy, which this image sets (`docker/Caddyfile`). The reverse proxy in front
sends everything but the logger routes (`/api/*`, `/auth/*`, `/tiles/*`, `/.well-known/*`,
`/healthz`, `/system/backup`, `/v/N/*.csv|car.png`) to port 8080. See tesla-rs `docs/ARCHITECTURE.md`,
« Déploiement découplé du front ».

Tailsa is not affiliated with Tesla, Inc.

## License

MIT OR Apache-2.0.

The navigation icons come from [Lucide](https://lucide.dev), under the ISC License: see
[LICENSE-LUCIDE](LICENSE-LUCIDE). The Geist typeface (`@fontsource-variable/geist`, bundled with the
build) is under the SIL Open Font License 1.1, shipped in its package.

## Development

Requires Node.js 22 or newer.

```sh
npm ci
npm run dev        # Vite dev server; proxies /api and /tiles to TAILSA_DEV_SERVER (default http://127.0.0.1:4000)
npm run check      # lint, typecheck, unit tests, production build
```

`../tesla-rs/dev/up.sh` starts the whole stack (Postgres, the server and this dev server) and
`dev/seed.sh` fills it with test data. `VITE_TAILSA_LIGHT_DOM=1 npm run dev` renders components in the
light DOM so element pickers can reach inner nodes; styles then leak between components, so the page
no longer looks like production.

## Constraints

- The image sends `script-src 'self'; style-src 'self'` (`docker/Caddyfile`). The build must not contain inline
  scripts, `<style>` elements or inline event handlers; `npm run build` checks `dist/index.html`.
- Colour tokens are defined once in `src/theme/tokens.ts` (light and dark). The theme follows
  `prefers-color-scheme` unless the user picks one in Settings (`data-theme` on `<html>`). Unit tests
  require 4.5:1 for text pairs and 3:1 for controls. Type sizes, spacing and radii are in
  `src/theme/global.css` (rem, fluid with `clamp()`), so the system text size scales the whole UI.
- Controls (`src/theme/shared.ts`): `button` is a secondary action, `.primary` the one main action
  of a view, `.danger` destructive, `.ghost` quiet; links styled as buttons use `.button`. Building
  blocks: `.card`, `.group` with `.item` rows (inset grouped list), `.tile.drive|.charge|.dc`
  (activity icon tiles), `.chip`, `dl.stats`, `.segmented`. Activity colours (`drive`, `charge`, `dc`
  and their `-soft` tints) are used as accents, never alone to carry meaning.
- Inline styles: never a `style` attribute (blocked by `style-src 'self'`, Lit's `styleMap` included);
  use `cssom()` from `src/lib/cssom.ts`, which sets properties through the CSSOM.
- Layout is mobile first (14 px base text on phones): a top bar (back, the car's name and model
  with a switcher when there are several, or the page title away from a car; account), no bottom
  bar: the overview cards open each page (controls, charges, trips, statistics) and the mini-map
  opens the location page; from 640 px the header with tabs.
- Remote controls (`/v/{id}/controls`, `src/lib/controls.ts`): the catalogue maps each card to
  the server's `POST /api/v1/vehicles/{id}/commands`; the cards shown are chosen per device
  (localStorage `tailsa.controls`), defaulting to the most common ones.
- Tyres (`/v/{id}/tyres`, `src/lib/tyres.ts`): the overview's tyres card opens the page. It reads
  `live.tyres_bar` (bar, one value per wheel), `live.tyres_detail` (per wheel: time of the last
  measure and the car's soft/hard warnings; recommended cold pressure per axle) and the car's
  `updated_at` from the summary. `tyres_detail` is null from a server that predates tesla-rs
  migration `0023` or before the car reports it: the page then drops those lines and keeps the rest.
  Tesla's compositor has no top view, so the car is drawn in `screen-tyres.ts`. State per wheel is
  shown by icon and text, not colour alone: low (more than 0.2 bar under the axle's recommended
  pressure, or under 2.6 bar without one), car alert (soft/hard warning), uneven (more than 0.3 bar
  below the highest wheel).
- Account pages: `/profile` holds the user's own security (password, two-factor, passkeys,
  devices); `/users` (admins) manages the other accounts, API tokens, sessions and the audit log.
- `api/openapi.json` is a copy of tesla-rs `server/openapi.json` (`npm run api:sync`).
  Details read top-down: map or hero, key figures, then figures, curves (one at a time) and the
  folded edit and tool sections.
- Languages: French (reference, `src/i18n/fr.ts`) and English (`src/i18n/en.ts`, same keys, checked by
  the type checker and a test). The system language is used first; Settings can override it on the
  device. All UI text goes through `t("key")`; dates and numbers through `src/lib/format.ts`.
  Text the server builds (summaries, connection guide, setting labels) stays in French.
- Navigation: every page except the top ones shows a back link to its parent page (`src/app/back.ts`).
  It goes back in history when the previous entry is that parent, so scroll and filters are kept.
- Accessibility baseline: native controls, label and control in the same shadow root, visible focus,
  44 px touch targets, `prefers-reduced-motion`, layouts from 360 px wide.
- The service worker (`sw/service-worker.js`, emitted as `dist/sw.js`) caches only the app shell, the
  hashed assets and the icons, so the app installs and opens offline. API responses and map tiles are
  never cached. Push notifications are sent by the server (ntfy or webhook), not by Web Push.

## Release

On `main`, the `publish` workflow pushes `ghcr.io/jcollonville/tailsa-web` (a `FROM scratch` image holding
`/dist`). Its digest is written to the job summary; tesla-rs pins it in `web.lock`.
