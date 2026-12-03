# Tailsa

Web and mobile interface for the self-hosted [tesla-rs](https://github.com/jcollonville/tesla-rs) logger (formerly "Tesla Logger" console).

Tailsa is a Lit + TypeScript single-page app. Its build is published as an OCI artifact
(`ghcr.io/jcollonville/tailsa-web`) that the server image pins by digest and serves at the root.

Tailsa is not affiliated with Tesla, Inc.

## License

MIT OR Apache-2.0.

The navigation icons come from [Lucide](https://lucide.dev), under the ISC License: see
[LICENSE-LUCIDE](LICENSE-LUCIDE).

## Development

Requires Node.js 22 or newer.

```sh
npm ci
npm run dev        # Vite dev server; proxies /api and /tiles to TAILSA_DEV_SERVER (default http://127.0.0.1:4000)
npm run check      # lint, typecheck, unit tests, production build
```

## Constraints

- The server sends `script-src 'self' 'nonce-…'; style-src 'self'`. The build must not contain inline
  scripts, `<style>` elements or inline event handlers; `npm run build` checks `dist/index.html`.
- Colour tokens are defined once in `src/theme/tokens.ts` (light and dark). The theme follows
  `prefers-color-scheme` unless the user picks one in Réglages (`data-theme` on `<html>`). Unit tests
  require 4.5:1 for text pairs and 3:1 for controls. Type sizes, spacing and radii are in
  `src/theme/global.css` (rem, fluid with `clamp()`), so the system text size scales the whole UI.
- Controls (`src/theme/shared.ts`): `button` is a secondary action, `.primary` the one main action
  of a view, `.danger` destructive, `.ghost` quiet; links styled as buttons use `.button`.
- Languages: French (reference, `src/i18n/fr.ts`) and English (`src/i18n/en.ts`, same keys, checked by
  the type checker and a test). The system language is used first; Réglages can override it on the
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
