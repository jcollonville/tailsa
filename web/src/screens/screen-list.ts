import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type { ChargeList, ChargeRow, DriveList, DriveRow, ListCursor, VehicleListQuery } from "../api/client.js";
import { filterQuery, href, listRoute, parseRoute, type ListFilters, type ListRoute, type Sort, type Source, type Suspect } from "../app/routes.js";
import { formStyles } from "../components/forms.js";
import { loader } from "../components/loader.js";
import { icon } from "../components/icons.js";
import "../components/ts-rows.js";
import { dayKey, dayLabel, fmt } from "../lib/format.js";
import { t } from "../i18n/i18n.js";
import { chargeTotalFacts, driveTotalFacts } from "../lib/describe.js";
import { Screen, dayEnd, dayStart, localTimeZone, type Load, type RefreshOptions } from "./common.js";
import { remember } from "./reads.js";

type ListData = {
  totals: DriveList["totals"] | ChargeList["totals"];
  items: Array<DriveRow | ChargeRow>;
  next: ListCursor | null;
};

const sourceLabels = (): Record<Source, string> => ({
  poll: t("list.poll"),
  stream: t("list.stream"),
  teslamate: t("list.teslamate"),
  manual: t("list.manual"),
});
const sortLabels = (): Record<Sort, string> => ({
  start: t("list.sortStart"),
  distance: t("list.sortDistance"),
  duration: t("list.sortDuration"),
});
const suspectLabels = (): Record<Suspect, string> => ({
  zero_km: t("list.zeroKm"),
  no_energy: t("list.noEnergy"),
  open: t("list.open"),
});

const listStyles = css`
  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ts-space-2);
  }
  .title-row h1 {
    margin: 0;
  }
  .list-toolbar {
    display: flex;
    gap: 2px;
    align-items: center;
    margin-right: -10px;
  }
  .list-toolbar .icon {
    position: relative;
  }
  .list-toolbar .icon[aria-pressed="true"]::after {
    content: "";
    position: absolute;
    top: 9px;
    right: 9px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ts-accent);
    box-shadow: 0 0 0 2px var(--ts-bg);
  }
  dl.totals {
    display: flex;
    gap: var(--ts-space-2);
    margin: 0 calc(-1 * var(--ts-gutter));
    padding: 2px var(--ts-gutter) 4px;
    overflow-x: auto;
    scrollbar-width: none;
    scroll-snap-type: x proximity;
    scroll-padding-inline: var(--ts-gutter);
  }
  dl.totals::-webkit-scrollbar {
    display: none;
  }
  dl.totals div {
    flex: none;
    min-width: 7.5rem;
    padding: 12px 14px;
    border-radius: var(--ts-radius);
    background: var(--ts-surface);
    border: 1px solid var(--ts-hairline);
    scroll-snap-align: start;
  }
  dl.totals dt {
    font-size: var(--ts-text-xs);
    color: var(--ts-muted);
  }
  dl.totals dd {
    margin: 2px 0 0;
    font-size: var(--ts-text-lg);
    font-weight: 650;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .day {
    display: grid;
    gap: var(--ts-space-2);
  }
  .day .day-head {
    position: sticky;
    top: calc(56px + env(safe-area-inset-top));
    z-index: 1;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--ts-space-3);
    margin: 0 calc(-1 * var(--ts-gutter));
    padding: var(--ts-space-3) var(--ts-gutter) var(--ts-space-1);
    background: linear-gradient(var(--ts-bg) 75%, transparent);
  }
  .day .day-head h2 {
    margin: 0;
    font-size: var(--ts-text-sm);
    font-weight: 650;
    letter-spacing: 0;
    text-transform: none;
    color: var(--ts-text);
  }
  .day .day-head span {
    font-size: var(--ts-text-sm);
    color: var(--ts-muted);
    font-variant-numeric: tabular-nums;
  }
  .day ul.group {
    gap: 0;
  }
  .day ul.group > li + li {
    border-top: 1px solid var(--ts-hairline);
    margin-left: 68px;
  }
  .day ul.group > li + li > * {
    margin-left: -68px;
  }
  .list-toolbar details.tools > summary::after {
    display: none;
  }
  @media (min-width: 640px) {
    .day .day-head {
      top: 64px;
    }
  }
  .list-toolbar .icon,
  .list-toolbar details.tools > summary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border: 0;
    border-radius: var(--ts-radius-pill);
    background: transparent;
    color: inherit;
    cursor: pointer;
    text-decoration: none;
  }
  .list-toolbar .icon:hover,
  .list-toolbar details.tools > summary:hover,
  .list-toolbar details.tools[open] > summary,
  .list-toolbar .icon[aria-pressed="true"] {
    background: var(--ts-surface-2);
  }
  .list-toolbar details.tools {
    position: relative;
  }
  .list-toolbar details.tools > summary {
    list-style: none;
  }
  .list-toolbar details.tools > summary::-webkit-details-marker {
    display: none;
  }
  .list-toolbar details.tools ul {
    position: absolute;
    right: 0;
    z-index: 20;
    min-width: 240px;
    margin: 8px 0 0;
    padding: 6px;
    list-style: none;
    background: var(--ts-surface);
    border: 1px solid var(--ts-hairline);
    border-radius: var(--ts-radius);
    box-shadow: var(--ts-shadow-2);
  }
  .list-toolbar details.tools li a {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    border-radius: var(--ts-radius-sm);
    color: var(--ts-text);
    text-decoration: none;
    font-size: var(--ts-text-sm);
    font-weight: 500;
  }
  .list-toolbar details.tools li a:hover {
    background: var(--ts-surface-2);
  }
  .filters-panel {
    padding: var(--ts-space-3) var(--ts-space-4);
    border: 1px solid var(--ts-hairline);
    border-radius: var(--ts-radius);
    background: var(--ts-surface);
  }
  dialog.sheet {
    position: fixed;
    inset: auto 0 0;
    width: 100%;
    max-width: 560px;
    max-height: 85vh;
    max-height: 85dvh;
    margin: auto auto 0;
    padding: 0;
    border: 0;
    border-radius: var(--ts-radius-lg) var(--ts-radius-lg) 0 0;
    overflow-y: auto;
    background: var(--ts-surface);
    color: var(--ts-text);
    box-shadow: var(--ts-shadow-2);
  }
  dialog.sheet::backdrop {
    background: rgb(0 0 0 / 45%);
  }
  .sheet-body {
    padding: 8px 16px calc(16px + env(safe-area-inset-bottom));
  }
  .sheet-body::before {
    content: "";
    display: block;
    width: 36px;
    height: 4px;
    margin: 0 auto 8px;
    border-radius: 2px;
    background: var(--ts-control-border);
  }
  .sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ts-space-2);
    margin-bottom: var(--ts-space-3);
  }
  .sheet-head h2 {
    margin: 0;
    font-size: var(--ts-text-lg);
  }
`;

export function groupByDay<T extends { start_at: string }>(items: T[], timeZone: string): { key: string; first: string; items: T[] }[] {
  const groups: { key: string; first: string; items: T[] }[] = [];
  for (const item of items) {
    const key = dayKey(item.start_at, timeZone);
    const last = groups.at(-1);
    if (last?.key === key) last.items.push(item);
    else groups.push({ key, first: item.start_at, items: [item] });
  }
  return groups;
}

/** API query for a list route: days become local-day instants. */
export function apiQuery(route: ListFilters): VehicleListQuery {
  return {
    ...(route.from !== null ? { from: dayStart(route.from) } : {}),
    ...(route.to !== null ? { to: dayEnd(route.to) } : {}),
    ...(route.source !== null ? { source: route.source } : {}),
    ...(route.minKm !== null ? { min_km: route.minKm } : {}),
    ...(route.minS !== null ? { min_s: route.minS } : {}),
    ...(route.suspect !== null ? { suspect: route.suspect } : {}),
    ...(route.sort !== "start" ? { sort: route.sort } : {}),
    ...(route.before !== null && route.beforeId !== null ? { before: route.before, before_id: route.beforeId } : {}),
  };
}

/** Distance driven or energy added over one day's rows, next to the day heading. */
function dayTotal(items: Array<DriveRow | ChargeRow>, drives: boolean): string {
  let sum = 0;
  for (const item of items) {
    const value = drives ? (item as DriveRow).distance_km : (item as ChargeRow).energy_added_kwh;
    if (typeof value === "number") sum += value;
  }
  return drives ? fmt.distance(sum) : `+${fmt.energy(sum)}`;
}

function isFiltered(route: ListRoute): boolean {
  return (
    route.from !== null ||
    route.to !== null ||
    route.source !== null ||
    route.suspect !== null ||
    route.minKm !== null ||
    route.minS !== null ||
    route.sort !== "start"
  );
}

/** Drives or charges of a vehicle, with the console filters, sort, and scroll pagination. */
export class ScreenList extends Screen {
  static override styles = [...Screen.styles, formStyles, listStyles];
  static override properties = {
    ...Screen.properties,
    route: { attribute: false },
    load: { state: true },
    loadingMore: { state: true },
    loadMoreError: { state: true },
    filtersOpen: { state: true },
    phone: { state: true },
  };

  declare route: ListRoute | null;
  declare load: Load<ListData>;
  declare loadingMore: boolean;
  declare loadMoreError: string;
  declare filtersOpen: boolean;
  declare phone: boolean;

  #mql: MediaQueryList | null = null;
  #sentinel: HTMLElement | null = null;
  #observer: IntersectionObserver | null = null;
  /** Bumped on successful page-1 refresh so in-flight loadMore results are discarded. */
  #listEpoch = 0;

  constructor() {
    super();
    this.route = null;
    this.load = { state: "loading" };
    this.loadingMore = false;
    this.loadMoreError = "";
    this.filtersOpen = false;
    this.phone = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#mql = typeof matchMedia === "function" ? matchMedia("(max-width: 639.98px)") : null;
    this.phone = this.#mql?.matches === true;
    this.#mql?.addEventListener("change", this.#onPhone);
  }

  override disconnectedCallback() {
    this.#disconnectObserver();
    this.#mql?.removeEventListener("change", this.#onPhone);
    this.#mql = null;
    super.disconnectedCallback();
  }

  readonly #onPhone = (event: MediaQueryListEvent) => {
    this.phone = event.matches;
    if (!event.matches) this.closeFiltersDialog();
  };

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("route")) {
      this.filtersOpen = false;
      const route = this.route;
      if (route !== null && route.before !== null) {
        this.dispatchEvent(
          new CustomEvent("ts-navigate", {
            detail: href({ ...route, before: null, beforeId: null }),
            bubbles: true,
            composed: true,
          }),
        );
      }
    }
    if (changed.has("route") || changed.has("api")) void this.refresh();
  }

  override updated(changed: PropertyValues<this>) {
    if (this.phone && (changed.has("filtersOpen") || changed.has("phone"))) {
      const dialog = this.filtersDialog();
      if (dialog !== null) {
        if (this.filtersOpen && !dialog.open) dialog.showModal();
        if (!this.filtersOpen && dialog.open) dialog.close();
      }
    }
    this.#wireObserver();
  }

  private get heading(): string {
    return this.route?.name === "charges" ? t("nav.charges") : t("nav.drives");
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const route = this.route;
    if (route === null) return;
    const key = `${route.name}:${href({ ...route, before: null, beforeId: null })}`;
    if (!quiet) {
      this.load = this.seed(key);
      this.loadMoreError = "";
      this.loadingMore = false;
    }
    const seeded = !quiet && this.load.state === "ready";
    if (seeded) this.announceTitle(this.heading);
    // Always load the canonical first page; cursor belongs to loadMore, not the URL.
    const query = apiQuery({ ...route, before: null, beforeId: null });
    const before = this.load;
    const depth = options.full === true && before.state === "ready" ? before.data.items.length : 0;
    let load = await this.fetch<ListData>(async (api) => {
      const listing =
        route.name === "drives" ? await api.driveList(route.vehicle, query) : await api.chargeList(route.vehicle, query);
      return { totals: listing.totals, items: listing.items, next: listing.next ?? null };
    }, key);
    if (route !== this.route) return;
    // A full refresh reads the list down to the depth already loaded, page after page, so the
    // pages the user had scrolled through stay shown, fresh.
    if (depth > 0 && load.state === "ready") {
      const deeper = await this.readDeeper(route, load.data, depth);
      if (route !== this.route) return;
      if (deeper === null) load = { state: "error", message: "" };
      else load = { state: "ready", data: deeper };
    }
    if (load.state === "ready") {
      this.#listEpoch += 1;
      // Drop ownership so a stale loadMore finally cannot clear a newer fetch's flag.
      this.loadingMore = false;
    }
    this.load = this.settle(this.load, load, quiet || seeded);
    if (!quiet && !seeded) this.announceTitle(this.heading);
  }

  /** Reads pages after `first` until `depth` items are held or the list ends; null if a page failed. */
  private async readDeeper(route: ListRoute, first: ListData, depth: number): Promise<ListData | null> {
    let data = first;
    while (data.items.length < depth && data.next !== null) {
      const cursor = data.next;
      const query = apiQuery({ ...route, before: cursor.before, beforeId: cursor.before_id });
      const load = await this.fetch<ListData>(async (api) => {
        const listing =
          route.name === "drives" ? await api.driveList(route.vehicle, query) : await api.chargeList(route.vehicle, query);
        return { totals: listing.totals, items: listing.items, next: listing.next ?? null };
      });
      if (load.state !== "ready") return null;
      data = { totals: data.totals, items: [...data.items, ...load.data.items], next: load.data.next ?? null };
    }
    if (this.api !== null) {
      remember(this.api, `${route.name}:${href({ ...route, before: null, beforeId: null })}`, data);
    }
    return data;
  }

  /** Append the next page; used by the sentinel observer and tests. */
  async loadMore(): Promise<void> {
    const current = this.load;
    if (this.loadingMore || current.state !== "ready" || current.data.next === null) return;
    const route = this.route;
    if (route === null) return;
    const cursor = current.data.next;
    const epoch = this.#listEpoch;
    this.loadingMore = true;
    this.loadMoreError = "";
    try {
      const query = apiQuery({ ...route, before: cursor.before, beforeId: cursor.before_id });
      const load = await this.fetch<ListData>(async (api) => {
        const listing =
          route.name === "drives" ? await api.driveList(route.vehicle, query) : await api.chargeList(route.vehicle, query);
        return { totals: listing.totals, items: listing.items, next: listing.next ?? null };
      });
      // Re-read after await: a refresh may have replaced this.load.
      const listing: Load<ListData> = this.load;
      if (epoch !== this.#listEpoch || route !== this.route || listing.state !== "ready") return;
      if (load.state !== "ready") {
        if (load.state === "error") this.loadMoreError = t("list.loadMoreFailed");
        return;
      }
      const merged: ListData = {
        totals: listing.data.totals,
        items: [...listing.data.items, ...load.data.items],
        next: load.data.next ?? null,
      };
      this.load = { state: "ready", data: merged };
      // The pages loaded so far are kept for the next visit and for an offline open, not only the first one.
      if (this.api !== null) {
        remember(this.api, `${route.name}:${href({ ...route, before: null, beforeId: null })}`, merged);
      }
    } finally {
      if (epoch === this.#listEpoch) this.loadingMore = false;
    }
  }

  #disconnectObserver() {
    this.#observer?.disconnect();
    this.#observer = null;
    this.#sentinel = null;
  }

  #wireObserver() {
    const hasNext = this.load.state === "ready" && this.load.data.next !== null;
    const sentinel = this.shadowRoot?.querySelector<HTMLElement>(".sentinel") ?? null;
    if (!hasNext || sentinel === null) {
      this.#disconnectObserver();
      return;
    }
    if (this.#observer !== null && this.#sentinel === sentinel) return;
    this.#disconnectObserver();
    this.#sentinel = sentinel;
    this.#observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void this.loadMore();
    });
    this.#observer.observe(sentinel);
  }

  override render() {
    const route = this.route;
    if (route === null) return nothing;
    const vehicle = route.vehicle;
    const filtered = isFiltered(route);
    const csv = this.csvHref(route);
    const drives = route.name === "drives";
    return html`<div class="stack">
      <div class="title-row">
      <h1>${this.heading}</h1>
      <div class="list-toolbar">
        <button
          type="button"
          class="icon"
          aria-label=${t("list.filters")}
          aria-pressed=${filtered ? "true" : "false"}
          aria-expanded=${this.filtersOpen ? "true" : "false"}
          @click=${this.toggleFilters}
        >
          ${icon("list-filter", filtered)}
        </button>
        ${route.name === "charges"
          ? html`<a class="icon" href=${href({ name: "charge-new", vehicle })} aria-label=${t("list.addCharge")}>${icon("plus")}</a>`
          : nothing}
        <details class="tools">
          <summary aria-label=${t("list.tools")}>${icon("ellipsis")}</summary>
          <ul>
            <li><a download href=${csv}>${t("list.csv")}</a></li>
            ${drives ? html`<li><a href=${href({ name: "suspects", vehicle })}>${t("list.suspects")}</a></li>` : nothing}
          </ul>
        </details>
      </div>
      </div>
      ${this.filtersOpen && !this.phone ? this.filtersPanel(route) : nothing}
      ${this.phone ? this.filtersSheet(route) : nothing}
      ${/* Drives and charges share this element: rebuild the rows, never morph one kind into the other. */ keyed(route.name, this.show(this.load, this.heading, (listing) => this.listing(route, listing)))}
    </div>`;
  }

  private csvHref(route: ListRoute): string {
    const csv = filterQuery({ ...route, from: null, to: null }, false);
    if (route.from !== null) csv.set("from", dayStart(route.from));
    if (route.to !== null) csv.set("to", dayEnd(route.to));
    const csvQuery = csv.toString();
    return `/v/${String(route.vehicle)}/${route.name}.csv${csvQuery ? `?${csvQuery}` : ""}`;
  }

  private readonly toggleFilters = () => {
    this.filtersOpen = !this.filtersOpen;
  };

  private readonly closeFilters = () => {
    this.filtersOpen = false;
  };

  private filtersDialog(): HTMLDialogElement | null {
    return this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#list-filters") ?? null;
  }

  private closeFiltersDialog() {
    const dialog = this.filtersDialog();
    if (dialog?.open === true) dialog.close();
  }

  private readonly onSheetClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) this.closeFilters();
  };

  private readonly onSheetClose = () => {
    this.filtersOpen = false;
  };

  private filtersPanel(route: ListRoute) {
    return html`<div class="filters-panel">${this.filterForm(route)}</div>`;
  }

  /* eslint-disable lit-a11y/click-events-have-key-events -- the dialog click is a tap on its
     backdrop; the keyboard closes it with Escape (native to <dialog>) or the Fermer button. */
  private filtersSheet(route: ListRoute) {
    return html`<dialog
      id="list-filters"
      class="sheet"
      aria-label=${t("list.filters")}
      @click=${this.onSheetClick}
      @close=${this.onSheetClose}
    >
      <div class="sheet-body">
        <div class="sheet-head">
          <h2>${t("list.filters")}</h2>
          <button type="button" class="ghost" @click=${this.closeFilters}>${t("nav.close")}</button>
        </div>
        ${this.filterForm(route)}
      </div>
    </dialog>`;
  }
  /* eslint-enable lit-a11y/click-events-have-key-events */

  private filterForm(route: ListRoute) {
    const filtered = isFiltered(route);
    const option = <T extends string>(labels: Record<T, string>, current: T | null, blank: string | null) => html`
      ${blank === null ? nothing : html`<option value="" ?selected=${current === null}>${blank}</option>`}
      ${(Object.keys(labels) as T[]).map((key) => html`<option value=${key} ?selected=${key === current}>${labels[key]}</option>`)}`;
    return html`<form class="toolbar" @submit=${this.onFilter} aria-label=${t("list.filters")}>
      <div class="field"><label for="from">${t("list.from")}</label><input id="from" name="from" type="date" .value=${route.from ?? ""} /></div>
      <div class="field"><label for="to">${t("list.to")}</label><input id="to" name="to" type="date" .value=${route.to ?? ""} /></div>
      <div class="field">
        <label for="source">${t("list.source")}</label>
        <select id="source" name="source">${option(sourceLabels(), route.source, t("list.all"))}</select>
      </div>
      ${route.name === "drives"
        ? html`<div class="field">
              <label for="min_km">${t("list.minKm")}</label>
              <input id="min_km" name="min_km" type="text" inputmode="decimal" autocomplete="off" .value=${route.minKm === null ? "" : String(route.minKm)} />
            </div>
            <div class="field">
              <label for="min_s">${t("list.minS")}</label>
              <input id="min_s" name="min_s" type="text" inputmode="numeric" autocomplete="off" .value=${route.minS === null ? "" : String(route.minS)} />
            </div>
            <div class="field">
              <label for="suspect">${t("list.suspect")}</label>
              <select id="suspect" name="suspect">${option(suspectLabels(), route.suspect, t("list.noFilter"))}</select>
            </div>`
        : nothing}
      <div class="field">
        <label for="sort">${t("list.sort")}</label>
        <select id="sort" name="sort">${option(sortLabels(), route.sort, null)}</select>
      </div>
      <button type="submit" class="primary">${t("list.apply")}</button>
      ${filtered ? html`<a class="button" href=${href(listRoute(route.name, route.vehicle))}>${t("list.showAll")}</a>` : nothing}
    </form>`;
  }

  private readonly onFilter = (event: SubmitEvent) => {
    event.preventDefault();
    const route = this.route;
    if (route === null || !(event.target instanceof HTMLFormElement)) return;
    const form = new FormData(event.target);
    const value = (name: string) => {
      const raw = form.get(name);
      return typeof raw === "string" ? raw.trim() : "";
    };
    const query = new URLSearchParams();
    for (const name of ["from", "to", "source", "min_km", "min_s", "suspect", "sort"]) {
      const raw = value(name);
      if (raw !== "") query.set(name, raw.replace(",", "."));
    }
    // Reuse the route parser so the URL keeps only valid values (and drops defaults).
    const target = href(parseRoute(href(listRoute(route.name, route.vehicle)), `?${query.toString()}`));
    this.filtersOpen = false;
    this.dispatchEvent(new CustomEvent("ts-navigate", { detail: target, bubbles: true, composed: true }));
  };

  private listing(route: ListRoute, listing: ListData): TemplateResult {
    const timeZone = localTimeZone();
    const drives = route.name === "drives";
    const facts = "distance_km" in listing.totals ? driveTotalFacts(listing.totals) : chargeTotalFacts(listing.totals);
    const totals =
      listing.totals.count > 0
        ? html`<section aria-label=${t("list.totals")}>
            <dl class="totals">${facts.map((fact) => html`<div><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}</dl>
          </section>`
        : nothing;
    if (listing.items.length === 0) {
      return html`${totals}<p class="notice">${drives ? t("list.noDrive") : t("list.noCharge")}</p>`;
    }
    const row = (item: DriveRow | ChargeRow) =>
      drives
        ? html`<li><ts-drive-row .drive=${item} time-zone=${timeZone}
            href=${href({ name: "drive", vehicle: route.vehicle, id: item.id })}></ts-drive-row></li>`
        : html`<li><ts-charge-row .charge=${item} time-zone=${timeZone}
            href=${href({ name: "charge", vehicle: route.vehicle, id: item.id })}></ts-charge-row></li>`;
    const items = listing.items;
    const body =
      route.sort === "start"
        ? groupByDay(items, timeZone).map(
            (group) => html`<section class="day" aria-labelledby=${`d-${group.key}`}>
              <div class="day-head">
                <h2 id=${`d-${group.key}`}>${dayLabel(group.first, timeZone)}</h2>
                <span>${dayTotal(group.items, drives)}</span>
              </div>
              <ul class="group">${group.items.map(row)}</ul>
            </section>`,
          )
        : html`<section class="day" aria-labelledby="sorted">
            <div class="day-head"><h2 id="sorted">${sortLabels()[route.sort]}</h2></div>
            <ul class="group">${items.map(row)}</ul>
          </section>`;
    return html`${totals}
      ${body}
      ${listing.next !== null ? html`<div class="sentinel" tabindex="-1" aria-hidden="true"></div>` : nothing}
      ${this.loadingMore ? loader(t("common.loading"), { inline: true }) : nothing}
      ${this.loadMoreError
        ? html`<p class="notice alert" role="alert">${this.loadMoreError}
            <button type="button" @click=${() => void this.loadMore()}>${t("list.retry")}</button></p>`
        : nothing}`;
  }
}

customElements.define("screen-list", ScreenList);

declare global {
  interface HTMLElementTagNameMap {
    "screen-list": ScreenList;
  }
}
