import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import type { ChargeList, ChargeRow, DriveList, DriveRow, VehicleListQuery } from "../api/client.js";
import { filterQuery, href, listRoute, parseRoute, type ListFilters, type ListRoute, type Sort, type Source, type Suspect } from "../app/routes.js";
import { formStyles } from "../components/forms.js";
import { icon } from "../components/icons.js";
import "../components/ts-rows.js";
import "../components/ts-summary-strip.js";
import { dayKey, dayLabel } from "../lib/format.js";
import { t } from "../i18n/i18n.js";
import { chargeTotalFacts, driveTotalFacts } from "../lib/describe.js";
import { Screen, dayEnd, dayStart, localTimeZone, type Load, type RefreshOptions } from "./common.js";

type Listing = DriveList | ChargeList;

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
  .list-toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ts-space-2);
    align-items: center;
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

/** Drives or charges of a vehicle, with the console filters, sort and "older" pages. */
export class ScreenList extends Screen {
  static override styles = [...Screen.styles, formStyles, listStyles];
  static override properties = {
    ...Screen.properties,
    route: { attribute: false },
    load: { state: true },
    filtersOpen: { state: true },
    phone: { state: true },
  };

  declare route: ListRoute | null;
  declare load: Load<Listing>;
  declare filtersOpen: boolean;
  declare phone: boolean;

  #mql: MediaQueryList | null = null;

  constructor() {
    super();
    this.route = null;
    this.load = { state: "loading" };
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
    this.#mql?.removeEventListener("change", this.#onPhone);
    this.#mql = null;
    super.disconnectedCallback();
  }

  readonly #onPhone = (event: MediaQueryListEvent) => {
    this.phone = event.matches;
    if (!event.matches) this.closeFiltersDialog();
  };

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("route") || changed.has("api")) void this.refresh();
    if (changed.has("route")) this.filtersOpen = false;
  }

  override updated(changed: PropertyValues<this>) {
    if (!this.phone || (!changed.has("filtersOpen") && !changed.has("phone"))) return;
    const dialog = this.filtersDialog();
    if (dialog === null) return;
    if (this.filtersOpen && !dialog.open) dialog.showModal();
    if (!this.filtersOpen && dialog.open) dialog.close();
  }

  private get heading(): string {
    return this.route?.name === "charges" ? t("nav.charges") : t("nav.drives");
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const route = this.route;
    if (route === null) return;
    // A live update only matters on the first page; older pages do not change.
    if (quiet && route.before !== null) return;
    if (!quiet) this.load = { state: "loading" };
    const query = apiQuery(route);
    const load = await this.fetch<Listing>((api) =>
      route.name === "drives" ? api.driveList(route.vehicle, query) : api.chargeList(route.vehicle, query),
    );
    if (route !== this.route) return;
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle(route.before !== null ? t("list.older", this.heading) : this.heading);
  }

  override render() {
    const route = this.route;
    if (route === null) return nothing;
    const vehicle = route.vehicle;
    const filtered = isFiltered(route);
    const csv = this.csvHref(route);
    const drives = route.name === "drives";
    return html`<div class="stack">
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
      ${this.filtersOpen && !this.phone ? this.filtersPanel(route) : nothing}
      ${this.phone ? this.filtersSheet(route) : nothing}
      ${this.show(this.load, this.heading, (listing) => this.listing(route, listing))}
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

  private listing(route: ListRoute, listing: Listing): TemplateResult {
    const timeZone = localTimeZone();
    const drives = route.name === "drives";
    const facts = "distance_km" in listing.totals ? driveTotalFacts(listing.totals) : chargeTotalFacts(listing.totals);
    const totals =
      listing.totals.count > 0
        ? html`<section class="card" aria-label=${t("list.totals")}>
            <ts-summary-strip ?compact=${this.phone} .facts=${facts}></ts-summary-strip>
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
    const items: (DriveRow | ChargeRow)[] = listing.items;
    const body =
      route.sort === "start"
        ? groupByDay(items, timeZone).map(
            (group) => html`<section class="day" aria-labelledby=${`d-${group.key}`}>
              <h2 id=${`d-${group.key}`}>${dayLabel(group.first, timeZone)}</h2>
              <ul>${group.items.map(row)}</ul>
            </section>`,
          )
        : html`<section class="day" aria-labelledby="sorted"><h2 id="sorted">${sortLabels()[route.sort]}</h2><ul>${items.map(row)}</ul></section>`;
    return html`${totals}
      <p class="muted" role="status">${t("list.shown", items.length, drives, route.before !== null)}</p>
      ${body}`;
  }
}

customElements.define("screen-list", ScreenList);

declare global {
  interface HTMLElementTagNameMap {
    "screen-list": ScreenList;
  }
}
