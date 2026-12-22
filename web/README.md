# Tailsa

Web interface of Tailsa, the self-hosted Tesla drive and charge archive (it replaced the former server-embedded console).
It lives in `web/` of [jcollonville/tailsa](https://github.com/jcollonville/tailsa); it was imported from
`jcollonville/tailsa-app` (now archived) with its history.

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
`/healthz`, `/system/backup`, `/v/N/*.csv|car.png`) to port 8080. See `docs/ARCHITECTURE.md` at the
repository root, « Déploiement découplé du front ».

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

`dev/up.sh` (repository root) starts the whole stack (Postgres, the server and this dev server) and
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
- Pull-to-refresh on the overview (touch, only at the top of the page; no button): re-opens the
  live connection (`ts-reconnect`), calls `POST /api/v1/vehicles/{id}/wake` (the server wakes the
  car and waits up to about 35 s; at most one `wake_up` per car every 30 s) and shows the result
  (« Connectée », « La voiture ne répond pas ») in the status region under the pull, then reads
  the car again. A viewer or a server without key just gets the reload.
- Tyres (`/v/{id}/tyres`, `src/lib/tyres.ts`): the overview's tyres card opens the page. It reads
  `live.tyres_bar` (bar, one value per wheel), `live.tyres_detail` (per wheel: time of the last
  measure and the car's soft/hard warnings; recommended cold pressure per axle) and the car's
  `updated_at` from the summary. `tyres_detail` is null from a server that predates
  migration `0023` or before the car reports it: the page then drops those lines and keeps the rest.
  Tesla's compositor has no top view, so the car is drawn in `screen-tyres.ts`. State per wheel is
  shown by icon and text, not colour alone: low (more than 0.2 bar under the axle's recommended
  pressure, or under 2.6 bar without one), car alert (soft/hard warning), uneven (more than 0.3 bar
  below the highest wheel).
- Account pages: `/profile` holds the user's own security (password, two-factor, passkeys,
  devices); `/users` (admins) manages the other accounts, API tokens, sessions and the audit log.
- The API contract is `../server/openapi.json` (generated by the logger with utoipa); there is no copy here.
  `npm run api:generate` writes `src/api/schema.d.ts` from it; `npm run api:check` (CI) fails if the
  committed types differ or if its `info.version` (`<API major>.<API minor>.0`) does not suit
  `src/api/version.ts`: `API_VERSION` (the major this build speaks) and `API_MINOR` (the oldest additive
  revision it works with; raise it in the change that starts using something new). At runtime another
  major stops the app; a logger older than `API_MINOR` only shows a warning banner.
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
  entry files of the build (precached from `index.html`, `scripts/precache.ts`), the hashed assets and
  the icons, so the app installs and opens at once, online or not: the shell is served from the cache
  and refreshed behind it (a release shows on the next open). API responses and map tiles are never
  cached by it. Push notifications are sent by the server (ntfy or webhook), not by Web Push.
- New UI version (`src/app/ui-update.ts`): the running bundle carries its build id; the app fetches
  `/version.json` (`Cache-Control: no-cache`, never handled by the service worker) on start, every
  5 minutes while the tab is visible, and when it becomes visible again (throttled to 30 s). A
  service-worker take-over after the first install also counts. The check never calls the logger
  or Tesla. When a newer build is found, a persistent bottom toast (`Nouvelle version disponible` /
  `Recharger`) reloads the app.
- Cache-first start and connection state (`src/app/cache.ts`, `src/lib/cache-store.ts`,
  `src/app/link.ts`). The app opens on what it last read: the last boot answer (user, cars, server info;
  without CSRF token, VIN or positions) and each screen's last read (`src/screens/reads.ts`, the
  summary and location of the overview kept up to date by live pushes) are kept in **IndexedDB**
  (database `tailsa-cache`; async, structured values, room for the readings; localStorage stays for
  small preferences). Entries older than 7 days are dropped. The cache is bound to one account and
  emptied on sign-out and on a lost session (a different account signing in on the device starts from
  nothing). Then the server is asked behind it and fresh data replaces the cached one. A blocked or
  full IndexedDB only means no persistent cache.
  The connection (`LinkMonitor`) is *connected* while the live socket is open **or** the last REST
  request reached the server (a gateway 502/503/504 or a failed request does not count), **unless the
  last REST request failed**: a background read that could not reach the server means the data is not
  refreshed, whatever the socket says, and only a REST answer clears that. A failed quiet refresh shows
  no notice on the screen: the banner is the only report. While shown, the shell asks the server every
  30 s (`/api/v1/info`), so a page that does not re-read by itself (a finished trip or charge) also
  notices; the device going offline (`offline` event) marks the link down at once. It starts
  *connecting* when the app opens; without a connection after 10 s (`CONNECTION_ERROR_GRACE_MS`) it is
  *failed*, never earlier (no error for a blip on open). Retries go on behind the banner: the start
  is retried after 5, 10, 20, then every 30 s, the live feed backs off by itself, and « Réessayer »,
  the network coming back, the page returning to the foreground or a pull-to-refresh try at once. A
  socket drop, or requests failing while the socket claims to be open, asks the server; the same
  states apply later in the session.
  The banner sits under the top bar (which keeps the notch inset) and stays with it when scrolling:
  neutral « Reconnexion au serveur… » (`role="status"`) while connecting, red
  (`--ts-danger` / `--ts-on-danger`, `role="alert"`) « Impossible de joindre le serveur… » with a retry
  button once failed (it stays red while retrying), « Connexion rétablie » for 2 s after a failure,
  nothing otherwise. Until connected, the vehicle commands (controls page, overview quick buttons, the
  wake of pull-to-refresh) and every write button (`Screen.locked`, `perform()`) are disabled; reading
  and navigating stay usable.
- Offline base data and car image. After a successful start the app reads ahead, in the background,
  the first page of the trips and of the charges, the three stats periods and the details of the 10
  newest trips and charges of each car (`src/app/prefetch.ts`), so those pages open offline even if
  never visited; every page visited is kept as before, and the pages loaded by scrolling a list are
  kept too. The caps stay: 60 reads in memory, 100 entries on the device (oldest evicted, the boot
  answer pinned), 7 days. The car renders (`/api/v1/vehicles/{id}/car.png`, same origin, allowed by
  `img-src 'self'`) are kept by the service worker in their own cache `tailsa-car-images`, cache
  first and refreshed behind, so the car shows offline and when the server is down; the cache survives
  a release and is deleted on sign-out, on a lost session and when another account signs in
  (`src/app/car-images.ts`). Map tiles (OpenFreeMap through the logger's proxy) are not cached: offline
  the trip and charge maps show their « map unavailable » fallback, the figures and curves stay.
- Full refresh on reconnect and pull-to-refresh. When the link goes from not connected to connected
  again, and on every pull-to-refresh, the screen shown reads all its data again from the server
  (`refresh({ quiet: true, full: true })`), with the API reads sent `cache: "no-store"`
  (`src/app/fresh.ts`); the memory and device caches only seed what is shown. The overview also
  reads the controls state again, a list is read from the first page down to the depth already
  loaded, and a finished trip or charge is read again. After a reconnect the base pages are read
  ahead again. Screens are created anew on navigation, so a screen opened later reads from the
  server anyway. Shown data stays until the fresh answer arrives; a failed full refresh is reported
  by the banner only. Pull-to-refresh keeps its wake and reconnect behaviour.

## Release

On `main`, a commit that changes the app runs the `web image` workflow (`.github/workflows/web-image.yml`
at the repository root): it pushes `ghcr.io/jcollonville/tailsa-web` (tags `main` and the full commit sha)
and writes the index digest to the run summary. Deploy it with `TAILSA_WEB_IMAGE=<image>@<digest>` in the
host's `.env`. A change that touches the API and the app is one pull request; deploy the logger first.
The Android app wraps this web app: `app/android/` at the repository root (`app/README.md`).
