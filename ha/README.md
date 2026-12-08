# `@jcollonville/tailsa-ha`

Shared presentation for the Tailsa Home Assistant card. Custom elements, no network calls, no authentication. The Home Assistant card must vendor it at **build time**. It must not load the script from a Tailsa server at runtime.

The package is `MIT OR Apache-2.0`, the same licence as the library crates. `tailsa-server` itself stays AGPL-3.0-only. The built bundle has no third-party runtime code, so a Home Assistant card can vendor it under MIT. `vite` and `jsdom` are development dependencies only and are not included in the published tarball.

## Elements

| Element | Data | Notes |
| --- | --- | --- |
| `tl-vehicle-card` | Vehicle state JSON | Official render via `image-url` only. Missing, 404, or a failed load shows `unavailable` (default follows `locale`). |
| `tl-car-image` | `image-url` | Same image behaviour, for the fleet card. |
| `tl-battery` | `level`, `limit`, `charging` | Charge-limit tick. |
| `tl-mini-map` | Projected paths in viewBox units | No tile fetch. Optional `slot="tiles"`. `latitude` / `longitude` are JS properties and are not written into the DOM. |
| `tl-drive-row` | `DriveJson` plus `energy_kwh`, `source` | `href` attribute. |
| `tl-charge-row` | `ChargeJson` | |
| `tl-day-group` | `heading`, `summary` attributes | Default slot is the rows. |
| `tl-recent-card` | Recent drive or charge, raw or preformatted | |
| `tl-summary-strip` | `[{label, value}]` or `StatsJson` | `variant="strip"` or `"card"`. |
| `tl-period-chips` | `[{id, label, href, current}]` | Fires `tl-change`. |
| `tl-tabs` | `[{id, label, href, selected}]` | Fires `tl-change`. Arrow keys move focus. |
| `tl-chart` | Bar or line payload used by the console (`data-chart`) | Same chart engine as the drive and charge detail pages. |

Every element accepts:

- `locale` (BCP 47). French formatting matches the console. Anything else uses `Intl`, with English strings when the locale is not French.
- `time-zone` (IANA).
- `theme`: `light`, `dark`, or omit to inherit tokens.
- `format`: a property (not an attribute) of optional formatters. See `FormatHooks` in `index.d.ts`.
- `strings`: a property that overrides individual labels.
- `data`: a property. Server-rendered pages may instead include `<script type="application/json">`.

JSON field names are the `/api/v1` snake_case names. Display strings such as `battery_text` win over raw numbers when both are present, which is how the console stays on its own formatter.

## Tokens

`tokens.css` defines `--tl-*` for light and dark (`prefers-color-scheme`). The console aliases the same names to its existing variables. A Home Assistant theme can set them on the card:

```css
ha-card {
  --tl-bg: var(--primary-background-color);
  --tl-surface: var(--card-background-color);
  --tl-text: var(--primary-text-color);
  --tl-muted: var(--secondary-text-color);
  --tl-accent: var(--primary-color);
  --tl-line: var(--divider-color);
}
```

Set `theme="dark"` when the card should ignore the OS scheme.

## Install in the Home Assistant card (`jcollonville/ha-tesla-logger`)

Releases are GitHub release assets, not a runtime script and not GitHub Packages (that registry requires a token even for public packages).

1. Pick a tag `ha-vX.Y.Z` (the `package.json` version with an `ha-v` prefix). Up to 0.1.0 the package was
   `@jcollonville/tesla-logger-ui` (tags `ui-v*`, bundle `dist/tesla-logger-ui.js`); the elements (`tl-*`),
   their properties and the `--tl-*` tokens are unchanged.
2. Download the tarball and `SHA256SUMS` from that release.
3. Check the sum, then install the tarball:

```bash
sha256sum -c SHA256SUMS
npm install ./jcollonville-tailsa-ha-X.Y.Z.tgz
```

Or, in `package.json`, pin the release asset directly:

```json
{
  "dependencies": {
    "@jcollonville/tailsa-ha": "https://github.com/jcollonville/tailsa/releases/download/ha-v0.2.0/jcollonville-tailsa-ha-0.2.0.tgz"
  }
}
```

Verify that URL's bytes against `SHA256SUMS` in CI before publishing the card.

```js
import "@jcollonville/tailsa-ha";
import "@jcollonville/tailsa-ha/tokens.css";

const card = document.createElement("tl-vehicle-card");
card.locale = hass.locale.language;
card.timeZone = hass.locale.time_zone || "UTC";
card.imageUrl = signedProxyUrl;
card.unavailable = hass.localize("ui.tesla_logger.image_unavailable");
card.data = stateFromApi;
```

`defineElements()` runs on import. The card bundle must include this module. Do not add a `<script src="https://…">` that loads it from a Tailsa server.

## Develop

```bash
cd ha
npm ci
npm test
npm run build
```

`dist/tailsa-ha.js` is committed; CI fails if it drifts from the source. Open `demo/index.html` via a static server (`npx serve ha`) to look at fixtures. Fixtures use invented place names and projected map paths. They contain no VIN, token, address, coordinate, or Tesla render.
