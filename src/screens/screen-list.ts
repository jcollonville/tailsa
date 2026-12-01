import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import type { ChargeList, ChargeRow, DriveList, DriveRow, VehicleListQuery } from "../api/client.js";
import { filterQuery, href, listRoute, parseRoute, type ListFilters, type ListRoute, type Sort, type Source, type Suspect } from "../app/routes.js";
import { formStyles } from "../components/forms.js";
import "../components/ts-rows.js";
import "../components/ts-summary-strip.js";
import { dayKey, dayLabel } from "../lib/format.js";
import { Screen, dayEnd, dayStart, localTimeZone, type Load, type RefreshOptions } from "./common.js";

type Listing = DriveList | ChargeList;

const SOURCE_LABELS: Record<Source, string> = {
  poll: "Interrogation (poll)",
  stream: "Télémétrie (stream)",
  teslamate: "Import TeslaMate",
  manual: "Saisie manuelle",
};
const SORT_LABELS: Record<Sort, string> = { start: "Date (récent d'abord)", distance: "Distance (longue d'abord)", duration: "Durée (longue d'abord)" };
const SUSPECT_LABELS: Record<Suspect, string> = {
  zero_km: "Distance nulle",
  no_energy: "Sans énergie",
  open: "Non terminé",
};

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

/** Drives or charges of a vehicle, with the console filters, sort and "older" pages. */
export class ScreenList extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = { ...Screen.properties, route: { attribute: false }, load: { state: true } };

  declare route: ListRoute | null;
  declare load: Load<Listing>;

  constructor() {
    super();
    this.route = null;
    this.load = { state: "loading" };
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("route") || changed.has("api")) void this.refresh();
  }

  private get heading(): string {
    return this.route?.name === "charges" ? "Charges" : "Trajets";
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
    if (!quiet) this.announceTitle(route.before !== null ? `${this.heading}, plus anciens` : this.heading);
  }

  override render() {
    const route = this.route;
    if (route === null) return nothing;
    const v = route.vehicle;
    return html`<div class="stack">
      <h1>${this.heading}</h1>
      <p class="actions">
        ${route.name === "drives"
          ? html`<a class="button" href=${href({ name: "suspects", vehicle: v })}>Trajets peut-être coupés</a>`
          : html`<a class="button" href=${href({ name: "charge-new", vehicle: v })}>Saisir une charge</a>`}
      </p>
      ${this.filters(route)}
      ${this.show(this.load, this.heading, (listing) => this.listing(route, listing))}
    </div>`;
  }

  private filters(route: ListRoute) {
    const csv = filterQuery({ ...route, from: null, to: null }, false);
    if (route.from !== null) csv.set("from", dayStart(route.from));
    if (route.to !== null) csv.set("to", dayEnd(route.to));
    const csvQuery = csv.toString();
    const filtered =
      route.from !== null || route.to !== null || route.source !== null || route.suspect !== null ||
      route.minKm !== null || route.minS !== null || route.sort !== "start";
    const option = <T extends string>(labels: Record<T, string>, current: T | null, blank: string | null) => html`
      ${blank === null ? nothing : html`<option value="" ?selected=${current === null}>${blank}</option>`}
      ${(Object.keys(labels) as T[]).map((key) => html`<option value=${key} ?selected=${key === current}>${labels[key]}</option>`)}`;
    return html`<details class="card" ?open=${filtered}>
      <summary class="text-link">Filtres et tri${filtered ? " (actifs)" : ""}</summary>
      <form class="toolbar" @submit=${this.onFilter} aria-label="Filtres et tri">
        <div class="field"><label for="from">Du</label><input id="from" name="from" type="date" .value=${route.from ?? ""} /></div>
        <div class="field"><label for="to">Au</label><input id="to" name="to" type="date" .value=${route.to ?? ""} /></div>
        <div class="field">
          <label for="source">Source</label>
          <select id="source" name="source">${option(SOURCE_LABELS, route.source, "Toutes")}</select>
        </div>
        ${route.name === "drives"
          ? html`<div class="field">
                <label for="min_km">Distance minimale (km)</label>
                <input id="min_km" name="min_km" type="text" inputmode="decimal" autocomplete="off" .value=${route.minKm === null ? "" : String(route.minKm)} />
              </div>
              <div class="field">
                <label for="min_s">Durée minimale (s)</label>
                <input id="min_s" name="min_s" type="text" inputmode="numeric" autocomplete="off" .value=${route.minS === null ? "" : String(route.minS)} />
              </div>
              <div class="field">
                <label for="suspect">Suspects</label>
                <select id="suspect" name="suspect">${option(SUSPECT_LABELS, route.suspect, "Aucun filtre")}</select>
              </div>`
          : nothing}
        <div class="field">
          <label for="sort">Trier par</label>
          <select id="sort" name="sort">${option(SORT_LABELS, route.sort, null)}</select>
        </div>
        <button type="submit" class="primary">Appliquer</button>
        ${filtered ? html`<a class="button" href=${href(listRoute(route.name, route.vehicle))}>Tout afficher</a>` : nothing}
      </form>
    </details>
    <p><a class="text-link" href=${`/v/${String(route.vehicle)}/${route.name}.csv${csvQuery ? `?${csvQuery}` : ""}`} download>
      Exporter en CSV (filtres appliqués)
    </a></p>`;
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
    this.dispatchEvent(new CustomEvent("ts-navigate", { detail: target, bubbles: true, composed: true }));
  };

  private listing(route: ListRoute, listing: Listing): TemplateResult {
    const timeZone = localTimeZone();
    const drives = route.name === "drives";
    const totals = listing.totals.length > 0
      ? html`<section class="card" aria-labelledby="totals"><h2 id="totals">Totaux de la sélection</h2>
          <ts-summary-strip .facts=${listing.totals}></ts-summary-strip></section>`
      : nothing;
    if (listing.items.length === 0) {
      return html`${totals}<p class="notice">${drives ? "Aucun trajet pour ces critères." : "Aucune charge pour ces critères."}</p>`;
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
        : html`<section class="day" aria-labelledby="sorted"><h2 id="sorted">${SORT_LABELS[route.sort]}</h2><ul>${items.map(row)}</ul></section>`;
    const next = listing.next;
    return html`${totals}
      <p class="muted" role="status">${String(items.length)} ${drives ? "trajets" : "charges"} affichés${route.before !== null ? " (plus anciens)" : ""}</p>
      ${body}
      <nav class="pager" aria-label="Pages">
        <ul>
          ${route.before !== null
            ? html`<li><a class="button" href=${href({ ...route, before: null, beforeId: null })}>Revenir au début</a></li>`
            : nothing}
          ${next
            ? html`<li><a class="button" rel="next" href=${href({ ...route, before: next.before, beforeId: next.before_id })}>
                ${route.sort === "start" ? "Plus anciens" : "Suite"}</a></li>`
            : nothing}
        </ul>
      </nav>`;
  }
}

customElements.define("screen-list", ScreenList);

declare global {
  interface HTMLElementTagNameMap {
    "screen-list": ScreenList;
  }
}
