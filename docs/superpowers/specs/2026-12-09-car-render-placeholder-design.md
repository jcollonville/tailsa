# Car render placeholder (server PNG)

## Goal

When no official Tesla vehicle render is available, `car.png` still returns a
simple generic silhouette PNG so overview and fleet cards always show an image
instead of an empty slot or a text fallback.

## Context

- Official renders come from Tesla's compositor, cached by `CarRenders`
  (`server/src/http/render.rs`).
- `GET /v/{id}/car.png` and `GET /api/v1/vehicles/{id}/car.png` currently
  return 404 when renders are disabled, the body/paint has no `Spec`, or the
  fetch fails.
- Summary `image_url` is set only when `look.render` is `Some`, so the web app
  omits `<ts-car-image>` when there is nothing to load.
- `CAR_RENDERS_ENABLED=false` (local `.env`) leaves every card without an
  image. Cybertruck and unknown paints never get a `Spec`.
- The crate already depends on `png` for validation; no new image stack.

## Decision

**Approach A:** ship one embedded placeholder PNG (`include_bytes!`) and serve
it as the fallback body for both car.png routes.

## Behaviour

### Asset

- One static PNG: transparent background, generic sedan side silhouette
  (not model-specific).
- Aspect ratio close to 16:7 to match `ts-car-image`.
- Stored under `server/` (e.g. `server/assets/car-placeholder.png`) and
  embedded at compile time. No runtime drawing.

### Routes

For a **visible** vehicle (`/v/...` session or `/api/...` token):

| Case | Response |
| --- | --- |
| Official render bytes available | 200, Tesla PNG (unchanged headers/ETag) |
| No `Spec`, renders disabled, fetch failed, or non-PNG | 200, placeholder PNG |
| Unknown / inaccessible vehicle | 404 (unchanged) |
| Invalid `?wheel=` preview | 400 (unchanged) |

Cache headers for the placeholder: private, long `max-age`, strong ETag over
the placeholder bytes (constant across vehicles).

### Summary / fleet JSON

- `image_url` is always set for a vehicle the caller can see, pointing at
  `/api/v1/vehicles/{id}/car.png` (with a version query: real `Spec::version()`
  when a render exists, else a fixed placeholder token such as `placeholder`).
- `car_render` stays meaning “an official Tesla render may be fetched” so
  Settings wheel preview logic does not treat the silhouette as a real
  compositor image.

### Web UI

No required change for the happy path: once `image_url` is always present,
existing `<ts-car-image>` usage shows the PNG. The text `car.imageMissing`
path remains for load errors only.

## Out of scope

- Per-model silhouettes.
- Changing Tesla fetch/cache policy when renders are enabled.
- Home Assistant card assets.
- Generating the PNG at runtime.

## Tests

- Visible vehicle with renders disabled → `car.png` is 200, `image/png`,
  placeholder magic/bytes.
- Visible vehicle with a cached official render → still returns the official
  bytes (not the placeholder).
- Inaccessible vehicle → still 404.
- Summary JSON for a vehicle without `Spec` includes non-null `image_url`
  ending in `/car.png` (with placeholder version query).

## Risks

- Callers that treated “no image” as HTTP 404 must accept 200 + silhouette;
  document in OpenAPI if the 404 description currently says “missing picture”.
- Binary asset in git; keep it small.
