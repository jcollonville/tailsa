# Drives & charges list: toolbar, condensed UI, infinite scroll

Date: 2026-12-04  
Status: approved for planning  
Scope: `screen-list`, `ts-rows`, `ts-summary-strip` (approach: evolve existing components)

## Goals

- Replace the loose filter `<details>`, CSV link, and suspects / add-charge actions with a compact **toolbar**.
- Remove selection-totals heading; **condense totals on mobile** as a horizontal strip with fade/peek.
- Remove “X drives/charges shown” and the pager; **lazy-load** older pages on scroll.
- On mobile, **condense drive/charge row stats**.

Applies to **both** drives and charges lists.

## Non-goals

- New API endpoints or cursor format.
- URL-synced scroll position (`before` / `before_id` in the address bar while scrolling).
- Redesigning the charge/drive **detail** screens.
- Extracting reusable `ts-list-toolbar` / `ts-infinite-list` packages (deferred unless needed later).

## Toolbar

Under the page `h1`, a single toolbar replaces today’s `actions` paragraph, filter `<details>`, and standalone CSV link.

| Control | Drives | Charges |
| --- | --- | --- |
| Filter icon button | Yes | Yes |
| Add charge | — | Icon button in the toolbar (not inside Tools) |
| Tools dropdown | CSV + Possibly split drives | CSV only |

- Filter button: `aria-label` for filters; pressed/active affordance (e.g. `aria-pressed` + visual mark) when any non-default filter/sort is active.
- Add charge: icon control with accessible name `list.addCharge`; navigates to charge-new.
- Tools: `details`-style menu consistent with the app header menu.
- CSV keeps current query behaviour (applied filters; day bounds expanded like today).

### Filters presentation

- **&lt; 640px (phone):** open filters in a bottom `<dialog class="sheet">` (same pattern as the mobile nav menu). Form = current fields. Apply / Show all; close sheet after successful apply.
- **≥ 640px:** toggle an **inline panel** under the toolbar (same form). Same apply → `ts-navigate` URL behaviour as today (`onFilter` + `parseRoute`).

## Selection totals

- Drop the “Selection totals” / `list.totals` heading.
- Keep the facts strip; put an accessible name on the region (`aria-label`) instead of a visible `h2`.
- Still omit the strip when `totals.count === 0`.
- **Desktop:** current auto-fit grid.
- **Mobile:** single horizontal scroll row of all facts, with a **right fade / peek** so overflow is discoverable. Prefer `overflow-x: auto` without nested scroll traps; keep vertical list scroll primary.

## Infinite scroll (URL-stable)

- Remove `list.shown` status text and the pager (“First” / “Older” / “Next”).
- Local state: accumulated `items`, `next` cursor, `loadingMore`, load-more error.
- Filter/sort/route change → reset list and fetch page 1. Canonical list URLs **omit** `before` / `before_id`.
- Bottom sentinel + `IntersectionObserver` → fetch `next`, **append** items; re-group by day when `sort === "start"`.
- Quiet/live refresh: first page only; **replace** items (do not append onto a quiet refresh).
- Load-more failure: keep shown items; show a short error + retry control.
- Incoming deep links with `?before=` / `before_id`: **replace the URL** (same filters/sort, cursor removed) and load page 1 so the address bar stays canonical.

## Row condensation (≤ 480px)

Desktop rows stay as they are (full labelled stats).

### Drives

Keep times, route, distance/duration. Stats line only:

- Battery span text without label: `45 → 80 %` (same `batterySpan` rules as today, including `—` when unknown).
- If usage (Wh/km) is known: append ` (172 Wh/km)` with no label. If usage is unknown: do not append parentheses.

### Charges

Keep times, place, energy/duration figures. Stats:

- **SoC interval bar** (reuse/refine `socBar`) instead of `45 → 80 %` text.
- **Type icon** beside the bar:
  1. **Supercharger (SOC)** if `charger_type` matches `/supercharg/i` (covers `Supercharger`, `Superchargeur`, …)
  2. Else **DC** if `is_dc === true`
  3. Else **AC** if `is_dc === false`
  4. Else **neutral** icon (`is_dc` null/unknown and not Supercharger)

## Data / state notes

- Reuse `apiQuery` and list API `next` cursor.
- Totals always reflect the **server selection** for the current filters (first-page response totals), not “loaded so far”.
- Icons: extend `icons.ts` as needed (filter/sliders, tools/ellipsis, plus, AC/DC/Supercharger/neutral).

## Testing

Update / add coverage in:

- `screen-list` / `parity` / `screens` tests: toolbar presence, filters sheet vs inline by breakpoint where practical, Tools links, no pager / no shown count, append-on-scroll (observer or imperative `loadMore` hook under test).
- `ts-rows` / components tests: mobile condensed markup for drive usage parentheses; charge SoC bar + type icon heuristic.
- `ts-summary-strip`: no dependency on a parent heading; horizontal layout styles acceptable to assert via CSS text or class.

## Risks

- Horizontal totals + vertical infinite list: verify touch scrolling does not fight.
- Shadow DOM + `IntersectionObserver`: observe a sentinel rendered in the list screen’s tree; disconnect on disconnect/route change.
- Supercharger detection is heuristic on free text; false negatives fall back to DC/AC/neutral.
