# Drives & charges list toolbar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compact list toolbar (filters sheet/inline + Tools), condensed mobile totals/rows, and URL-stable infinite scroll for drives and charges lists.

**Architecture:** Evolve `ScreenList`, `TsDriveRow` / `TsChargeRow`, and `TsSummaryStrip` in place. Filters toggle a phone bottom sheet (`<dialog class="sheet">`) or desktop inline panel. List state accumulates pages via `next` cursor; URL never carries `before`/`before_id` while scrolling. Mobile row condensation is CSS dual-markup (≤480px) so tests can assert both trees without mocking `matchMedia`.

**Tech Stack:** Lit 3 web components, Vitest + jsdom, existing `apiQuery` / routes, Lucide inline SVG icons, French/English `t()` catalogue.

**Spec:** `docs/superpowers/specs/2026-12-04-drives-charges-list-toolbar-design.md`

## Global Constraints

- Comments and code identifiers in English; user-facing strings via `t()` only (fr/en catalogues must stay in sync).
- Phone breakpoint for filters sheet: `max-width: 639.98px` (same as app `PHONE`).
- Row condensation breakpoint: `max-width: 480px` (existing `ts-rows` media query).
- Infinite scroll: append in memory; canonical list URLs omit cursor params.
- Prefer `rtk` prefix for shell commands in this repo (`rtk npm test -- …`).
- Do not commit unrelated dirty workspace files; commit only files touched by each task.
- YAGNI: no new shared `ts-list-toolbar` package.

## File map

| File | Responsibility |
| --- | --- |
| `src/components/icons.ts` (+ test) | New Lucide icons: filter, tools, plus, plug, zap, ev-charger (or equivalent) |
| `src/lib/charge-kind.ts` (+ test) | Pure heuristic Supercharger / DC / AC / unknown |
| `src/components/ts-summary-strip.ts` (+ test) | Optional compact horizontal scroll + fade; region label via host attr or prop |
| `src/components/ts-rows.ts` (+ `components.test.ts`) | Mobile condensed drive/charge stats |
| `src/screens/screen-list.ts` (+ `screens.test.ts`, `parity.test.ts`) | Toolbar, filters UI, infinite scroll, totals without heading |
| `src/i18n/fr.ts`, `src/i18n/en.ts` | New keys (`list.tools`, `list.loadMoreFailed`, …); remove unused `list.shown` / pager keys if unused |

---

### Task 1: Icons + charge kind helper

**Files:**
- Modify: `src/components/icons.ts`
- Modify: `src/components/icons.test.ts`
- Create: `src/lib/charge-kind.ts`
- Create: `src/lib/charge-kind.test.ts`

**Interfaces:**
- Produces: `IconName` includes `"list-filter" | "ellipsis" | "plus" | "plug" | "zap" | "ev-charger"`
- Produces: `export type ChargeKind = "supercharger" | "dc" | "ac" | "unknown"`
- Produces: `export function chargeKind(input: { charger_type?: string | null; is_dc?: boolean | null }): ChargeKind`

- [ ] **Step 1: Write failing tests**

```ts
// src/lib/charge-kind.test.ts
import { describe, expect, it } from "vitest";
import { chargeKind } from "./charge-kind.js";

describe("chargeKind", () => {
  it("detects Tesla Superchargers from charger_type", () => {
    expect(chargeKind({ charger_type: "Superchargeur", is_dc: true })).toBe("supercharger");
    expect(chargeKind({ charger_type: "Tesla Supercharger", is_dc: true })).toBe("supercharger");
  });
  it("falls back to DC, AC, then unknown", () => {
    expect(chargeKind({ charger_type: "CCS", is_dc: true })).toBe("dc");
    expect(chargeKind({ charger_type: null, is_dc: false })).toBe("ac");
    expect(chargeKind({ charger_type: null, is_dc: null })).toBe("unknown");
  });
});
```

```ts
// append to icons.test.ts
it("has toolbar and charge-type icons", () => {
  for (const name of ["list-filter", "ellipsis", "plus", "plug", "zap", "ev-charger"] as const) {
    expect(ICONS[name]).toBeTruthy();
  }
});
```

- [ ] **Step 2: Run tests — expect FAIL**

Run: `rtk npm test -- src/lib/charge-kind.test.ts src/components/icons.test.ts`  
Expected: FAIL (module / keys missing)

- [ ] **Step 3: Implement**

```ts
// src/lib/charge-kind.ts
export type ChargeKind = "supercharger" | "dc" | "ac" | "unknown";

export function chargeKind(input: { charger_type?: string | null; is_dc?: boolean | null }): ChargeKind {
  if (typeof input.charger_type === "string" && /supercharg/i.test(input.charger_type)) return "supercharger";
  if (input.is_dc === true) return "dc";
  if (input.is_dc === false) return "ac";
  return "unknown";
}
```

Add Lucide paths (lucide-static 1.85.0 style, same stroke conventions as existing entries) to `ICONS` for: `list-filter`, `ellipsis`, `plus`, `plug`, `zap`, `ev-charger`. Copy paths from Lucide docs / lucide-static for those names. If `ev-charger` is unavailable in 1.85.0, use Lucide `charging-station` paths and name the key `"ev-charger"` anyway (alias in comment).

- [ ] **Step 4: Run tests — expect PASS**

Run: `rtk npm test -- src/lib/charge-kind.test.ts src/components/icons.test.ts`

- [ ] **Step 5: Commit**

```bash
rtk git add src/lib/charge-kind.ts src/lib/charge-kind.test.ts src/components/icons.ts src/components/icons.test.ts
rtk git commit -m "$(cat <<'EOF'
Add list toolbar icons and charge type heuristic.

EOF
)"
```

---

### Task 2: Summary strip — no heading dependency + mobile scroll

**Files:**
- Modify: `src/components/ts-summary-strip.ts`
- Modify: `src/components/components.test.ts`

**Interfaces:**
- Produces: host supports optional `compact` reflected boolean; when set (or always under `@media (max-width: 480px)` via CSS on `:host`), `dl` is a horizontal scroll row with right fade via mask/gradient on a wrapper.
- Spec: parent supplies `aria-label` on wrapping `<section>`; strip itself needs no `h2`.

- [ ] **Step 1: Write failing test**

```ts
it("can lay out facts in a horizontally scrollable compact row", async () => {
  const { root, el } = await mount("ts-summary-strip", {
    facts: [
      { label: "Trajets", value: "12" },
      { label: "Distance", value: "100 km" },
      { label: "Énergie", value: "20 kWh" },
    ],
  });
  el.setAttribute("compact", "");
  await el.updateComplete;
  expect(root.querySelector(".scroller")).not.toBeNull();
  expect(getComputedStyle(root.querySelector(".scroller")!).overflowX).toMatch(/auto|scroll/);
});
```

(If `getComputedStyle` is unreliable in jsdom for overflow, assert class `scroller` + CSS text contains `overflow-x: auto` and a fade/mask rule instead.)

- [ ] **Step 2: Run test — expect FAIL**

Run: `rtk npm test -- src/components/components.test.ts -t "horizontally scrollable"`

- [ ] **Step 3: Implement**

In `ts-summary-strip.ts`:
- Add property `compact` (`type: Boolean, reflect: true`).
- Wrap `dl` in `<div class="scroller">` when compact (or always wrap; style only when `:host([compact])`).
- CSS for `:host([compact])`:
  - `.scroller { overflow-x: auto; -webkit-overflow-scrolling: touch; mask-image: linear-gradient(90deg, #000 85%, transparent); }` (or `::after` fade peek)
  - `dl { display: flex; flex-wrap: nowrap; gap: 16px; width: max-content; }`
  - `div { flex: 0 0 auto; min-width: 5.5rem; }`
- Keep default grid when not compact.

- [ ] **Step 4: Run tests — expect PASS**

Run: `rtk npm test -- src/components/components.test.ts`

- [ ] **Step 5: Commit**

```bash
rtk git add src/components/ts-summary-strip.ts src/components/components.test.ts
rtk git commit -m "$(cat <<'EOF'
Add compact horizontal layout for summary strip totals.

EOF
)"
```

---

### Task 3: Condensed mobile drive & charge rows

**Files:**
- Modify: `src/components/ts-rows.ts`
- Modify: `src/components/components.test.ts`
- Modify: `src/i18n/fr.ts`, `src/i18n/en.ts` (aria labels for charge kind icons if needed)

**Interfaces:**
- Consumes: `chargeKind()` from Task 1; `icon()`; existing `socBar`, `batterySpan`, `efficiency`
- Produces: `.stats-full` (desktop) and `.stats-compact` (mobile) in both row components

- [ ] **Step 1: Write failing tests**

```ts
it("on mobile markup, drive stats show battery and parenthetical usage only", async () => {
  const { root } = await mount("ts-drive-row", { drive, href: "/v/1/drives/41", timeZone: "UTC" });
  const compact = root.querySelector(".stats-compact");
  expect(compact).not.toBeNull();
  expect(compact?.textContent.replace(/\s+/g, " ").trim()).toMatch(/80 → 75\s*%/);
  expect(compact?.textContent).toMatch(/\(\s*\d+[\s\u202f]*Wh\/km\s*\)/);
  expect(compact?.textContent).not.toContain("Conso.");
  expect(compact?.textContent).not.toContain("Batterie");
  expect(compact?.textContent).not.toContain("Énergie");
});

it("on mobile markup, charge stats show SoC bar and type icon", async () => {
  const { root } = await mount("ts-charge-row", {
    charge: { ...charge, is_dc: true, charger_type: "Superchargeur" },
    href: "/v/1/charges/7",
    timeZone: "UTC",
  });
  expect(root.querySelector(".stats-compact svg.soc")).not.toBeNull(); // or .stats-compact svg[viewBox="0 0 100 6"]
  expect(root.querySelector('.stats-compact [data-kind="supercharger"]')).not.toBeNull();
});
```

Also keep existing desktop stats tests green (they query `.stats` — update selectors to `.stats-full` if needed).

- [ ] **Step 2: Run tests — expect FAIL**

Run: `rtk npm test -- src/components/components.test.ts -t "mobile markup"`

- [ ] **Step 3: Implement row markup**

In `TsDriveRow.render()` stats:

```html
<span class="stats stats-full">…existing labelled stats…</span>
<span class="stats stats-compact">
  <span>${batterySpan(...)}${wh === null ? nothing : html` (${unit(wh, 0, "Wh/km")})`}</span>
</span>
```

In `TsChargeRow.render()`:

```html
<span class="stats stats-full">…existing…</span>
<span class="stats stats-compact">
  <span class="kind" data-kind=${kind} aria-label=${labelFor(kind)}>${icon(iconFor(kind))}</span>
  ${socBar(start, end) /* ensure svg gets class="soc" or wrap */}
</span>
```

Map kind → icon: `supercharger`→`ev-charger`, `dc`→`zap`, `ac`→`plug`, `unknown`→ a neutral icon (reuse `circle-user` is wrong; prefer a simple `circle` Lucide path added as `"circle"` in Task 1 if missing — **if not added in Task 1, add `"circle"` icon here and extend Task 1 icons test**).

CSS:

```css
.stats-compact { display: none; }
@media (max-width: 480px) {
  .stats-full { display: none; }
  .stats-compact { display: flex; align-items: center; gap: 8px; }
}
```

Refine `socBar` to accept/add `class="soc"` on the root `<svg>`.

i18n keys (fr/en): `rows.kindSupercharger`, `rows.kindDc`, `rows.kindAc`, `rows.kindUnknown` for `aria-label`.

- [ ] **Step 4: Run tests — expect PASS**

Run: `rtk npm test -- src/components/components.test.ts src/i18n/i18n.test.ts`

- [ ] **Step 5: Commit**

```bash
rtk git add src/components/ts-rows.ts src/components/components.test.ts src/i18n/fr.ts src/i18n/en.ts src/components/icons.ts src/components/icons.test.ts
rtk git commit -m "$(cat <<'EOF'
Condense mobile drive and charge row stats.

EOF
)"
```

---

### Task 4: List toolbar, filters sheet/inline, Tools menu

**Files:**
- Modify: `src/screens/screen-list.ts`
- Modify: `src/screens/screens.test.ts`
- Modify: `src/screens/parity.test.ts`
- Modify: `src/i18n/fr.ts`, `src/i18n/en.ts`

**Interfaces:**
- Produces: state `filtersOpen: boolean`, `phone: boolean` (matchMedia `max-width: 639.98px`)
- Produces: toolbar with filter button, optional add-charge, Tools `details`
- Consumes: icons from Task 1

- [ ] **Step 1: Update / write failing tests**

Rewrite parity test that currently expects `a[rel=next]` and suspects as top-level button:

```ts
it("shows totals, toolbar Tools with suspects, and no pager", async () => {
  const { root } = await mount("screen-list", {
    api: fakeApi({
      driveList: () => fakeApi().driveList(1, {}).then((list) => ({
        ...list,
        next: { before: "2026-11-30T08:00:00Z", before_id: 41 },
      })),
    }),
    route: listRoute("drives", 1),
  });
  expect(root.querySelector("ts-summary-strip")).not.toBeNull();
  expect(root.querySelector("#totals")).toBeNull(); // no h2 id=totals
  expect(root.querySelector("a[rel=next]")).toBeNull();
  expect(root.querySelector(".list-toolbar")).not.toBeNull();
  expect(root.querySelector('details.tools a[href="/v/1/drives/suspects"]')).not.toBeNull();
  expect(root.querySelector("a[download]")?.getAttribute("href")).toMatch(/^\/v\/1\/drives\.csv/);
});
```

Update `screens.test.ts` “groups drives…” to open filters (click filter button or set `filtersOpen`) before reading `#from`, and find CSV inside Tools.

Charges: assert toolbar contains add-charge link to `/v/1/charges/new` (or whatever `charge-new` href is — check `href({ name: "charge-new", vehicle })`).

Filter apply test: form may live in sheet/panel — still `form` submit → same navigate URL.

- [ ] **Step 2: Run targeted tests — expect FAIL**

Run: `rtk npm test -- src/screens/parity.test.ts src/screens/screens.test.ts -t "toolbar|filters|CSV|groups drives|navigates when the filter"`

- [ ] **Step 3: Implement toolbar + filters UI in `screen-list.ts`**

Structure:

```ts
filtersOpen = false;
phone = false;
#mql: MediaQueryList | null = null;

connectedCallback() {
  super.connectedCallback();
  this.#mql = matchMedia("(max-width: 639.98px)");
  this.phone = this.#mql.matches;
  this.#mql.addEventListener("change", this.#onPhone);
}
disconnectedCallback() {
  this.#mql?.removeEventListener("change", this.#onPhone);
  super.disconnectedCallback();
}
```

Render after `h1`:

```html
<div class="list-toolbar">
  <button type="button" class="icon" aria-label=${t("list.filters")}
    aria-pressed=${filtered ? "true" : "false"}
    aria-expanded=${this.filtersOpen ? "true" : "false"}
    @click=${this.toggleFilters}>${icon("list-filter", filtered)}</button>
  ${route.name === "charges"
    ? html`<a class="icon" href=${href({ name: "charge-new", vehicle })} aria-label=${t("list.addCharge")}>${icon("plus")}</a>`
    : nothing}
  <details class="tools">
    <summary aria-label=${t("list.tools")}>${icon("ellipsis")}</summary>
    <ul>
      <li><a download href=${csvHref}>${t("list.csv")}</a></li>
      ${drives ? html`<li><a href=${suspectsHref}>${t("list.suspects")}</a></li>` : nothing}
    </ul>
  </details>
</div>
${this.filtersOpen && !this.phone ? this.filtersPanel(route) : nothing}
${this.phone ? this.filtersSheet(route) : nothing}
```

- Sheet: `<dialog class="sheet" id="list-filters">` with form; `showModal()` when opening on phone; close on apply / cancel.
- Inline panel: same form fields as today’s `filters()`.
- Remove old `<details class="card">` filters, standalone CSV `<p>`, and drives/charges `actions` paragraph.
- Totals: `<section class="card" aria-label=${t("list.totals")}><ts-summary-strip ?compact=${this.phone} .facts=${facts}></ts-summary-strip></section>` — keep `list.totals` string as **aria-label only** (visible heading removed).

Add styles for `.list-toolbar` (flex, gap, min 44px targets) and reuse sheet styles via shared/form patterns; if sheet CSS lives only in `tailsa-app`, duplicate the minimal sheet rules into `screen-list` / `formStyles` / `shared` so the dialog looks correct inside the screen shadow root.

i18n: add `list.tools` (fr: « Outils », en: « Tools »). Keep `list.totals` for aria-label.

- [ ] **Step 4: Run tests — expect PASS**

Run: `rtk npm test -- src/screens/parity.test.ts src/screens/screens.test.ts src/i18n/i18n.test.ts`

- [ ] **Step 5: Commit**

```bash
rtk git add src/screens/screen-list.ts src/screens/parity.test.ts src/screens/screens.test.ts src/i18n/fr.ts src/i18n/en.ts
rtk git commit -m "$(cat <<'EOF'
Add list toolbar with filter sheet and Tools menu.

EOF
)"
```

---

### Task 5: Infinite scroll (URL-stable)

**Files:**
- Modify: `src/screens/screen-list.ts`
- Modify: `src/screens/parity.test.ts`
- Modify: `src/screens/screens.test.ts`
- Modify: `src/i18n/fr.ts`, `src/i18n/en.ts`
- Optionally modify: `src/app/routes.ts` only if stripping cursor is easier at parse time — **prefer strip via navigate from ScreenList**

**Interfaces:**
- Produces: `loadMore(): Promise<void>` (callable from tests; also used by IntersectionObserver)
- Produces: accumulated items in ready view state
- Removes: pager nav, `list.shown` status line

- [ ] **Step 1: Write failing tests**

```ts
it("appends the next page when loadMore runs, without changing the route cursor", async () => {
  const pages = [
    { items: [{ ...driveRow, id: 41 }], totals: driveTotals, next: { before: "2026-11-30T08:00:00Z", before_id: 41 } },
    { items: [{ ...driveRow, id: 40, start_at: "2026-11-29T08:00:00Z" }], totals: driveTotals, next: null },
  ];
  let calls = 0;
  const { el, root } = await mount("screen-list", {
    api: fakeApi({ driveList: () => Promise.resolve(pages[calls++]!) }),
    route: listRoute("drives", 1),
  });
  expect(root.querySelectorAll("ts-drive-row")).toHaveLength(1);
  await el.loadMore();
  await el.updateComplete;
  expect(root.querySelectorAll("ts-drive-row")).toHaveLength(2);
  expect(el.route?.before).toBeNull();
  expect(root.querySelector(".pager")).toBeNull();
  expect(root.textContent).not.toMatch(/trajet[s]? affiché/i);
});

it("strips before cursor from the URL on first paint", async () => {
  const { el } = await mount("screen-list", {
    api: fakeApi(),
    route: listRoute("drives", 1, { before: "2026-11-30T08:00:00Z", beforeId: 41 }),
  });
  const seen = navigations(el);
  // allow microtask / willUpdate
  await el.updateComplete;
  expect(seen.some((href) => href === "/v/1/drives" || href.startsWith("/v/1/drives?"))).toBe(true);
  expect(seen.every((href) => !href.includes("before="))).toBe(true);
});
```

Add i18n keys used by error UI: `list.loadMoreFailed`, `list.retry`.

Remove / rewrite tests that assert `a[rel=next]` or `list.shown`.

- [ ] **Step 2: Run tests — expect FAIL**

Run: `rtk npm test -- src/screens/parity.test.ts -t "appends the next page|strips before|toolbar Tools"`

- [ ] **Step 3: Implement accumulation + observer**

Replace single-page `Load<Listing>` usage with:

```ts
type ListData = {
  totals: DriveList["totals"] | ChargeList["totals"];
  items: Array<DriveRow | ChargeRow>;
  next: { before: string; before_id: number } | null;
};

load: Load<ListData>;
loadingMore = false;
loadMoreError = "";
#sentinel: HTMLElement | null = null;
#observer: IntersectionObserver | null = null;
```

`refresh()` (non-quiet): fetch **without** cursor (`apiQuery` but force `before`/`beforeId` null even if route still has them during redirect). Set `items`/`next`/`totals` from response.

Quiet refresh: if ready, replace `items` with first page only (spec).

`async loadMore()`:
- no-op if `loadingMore` or no `next` or load not ready
- fetch with `apiQuery({ ...route, before: next.before, beforeId: next.before_id })`
- append `items`, replace `next`
- on error set `loadMoreError` and keep items

In `listing()` render: remove shown paragraph + pager; add:

```html
<div class="sentinel" tabindex="-1" aria-hidden="true"></div>
${this.loadingMore ? html`<p role="status">${t("common.loading")}</p>` : nothing}
${this.loadMoreError
  ? html`<p class="notice alert" role="alert">${this.loadMoreError}
      <button type="button" @click=${() => void this.loadMore()}>${t("list.retry")}</button></p>`
  : nothing}
```

Wire observer in `updated()` when ready: observe `.sentinel`; callback → `void this.loadMore()`. Disconnect on disconnect / when no next.

Cursor strip: in `willUpdate`, if `route.before !== null`, dispatch `ts-navigate` with `href({ ...route, before: null, beforeId: null })` once (guard with a flag or compare) and return before fetching with cursor.

Delete unused i18n keys `list.shown`, `list.pages`, `list.first`, `list.olderButton`, `list.next` only after grep shows no remaining references (including `list.older` title if still used — **keep `list.older` if still used for announceTitle; stop calling announceTitle with older when cursor URLs disappear**).

- [ ] **Step 4: Run full related suite — expect PASS**

Run: `rtk npm test -- src/screens/parity.test.ts src/screens/screens.test.ts src/components/components.test.ts src/i18n/i18n.test.ts`

- [ ] **Step 5: Commit**

```bash
rtk git add src/screens/screen-list.ts src/screens/parity.test.ts src/screens/screens.test.ts src/i18n/fr.ts src/i18n/en.ts
rtk git commit -m "$(cat <<'EOF'
Lazy-load list pages on scroll with a stable URL.

EOF
)"
```

---

### Task 6: Final verification

**Files:** none new — verify only

- [ ] **Step 1: Full test run**

Run: `rtk npm test`  
Expected: all green

- [ ] **Step 2: Manual checklist (dev)**

- Phone width: filter opens sheet; Tools has CSV (+ suspects on drives); add-charge icon on charges.
- Desktop: filter toggles inline panel.
- Scroll loads more; URL has no `before`.
- Totals: no visible “Selection totals”; mobile horizontal scroll with fade.
- Drive row mobile: `80 → 75 % (150 Wh/km)` style; charge row: bar + icon.

- [ ] **Step 3: Commit only if Step 1 left dirty fixes**

```bash
rtk git status
# if fixes: commit with message describing the fix
```

---

## Spec coverage check

| Spec requirement | Task |
| --- | --- |
| Toolbar filter + Tools (CSV, suspects) | 4 |
| Add charge in toolbar | 4 |
| Filters sheet phone / inline desktop | 4 |
| Remove totals heading; aria-label; mobile horizontal + fade | 2 + 4 |
| Remove shown count + pager; append scroll; stable URL; strip `before` | 5 |
| Drive mobile battery + (usage) | 3 |
| Charge mobile SoC bar + AC/DC/Supercharger/unknown | 1 + 3 |
| Quiet refresh replaces page 1 | 5 |
| Load-more error + retry | 5 |

## Placeholder / consistency review

- Icon name `ev-charger` may map to Lucide `charging-station` paths — documented in Task 1.
- Neutral charge kind needs a `circle` (or similar) icon — Task 3 requires adding it if missing from Task 1.
- Sheet CSS must live where `screen-list` can style its dialog (shadow root) — called out in Task 4.
- No TBD left in task steps.
