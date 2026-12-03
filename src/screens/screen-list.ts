import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import type { ChargeList, ChargeRow, DriveList, DriveRow, VehicleListQuery } from "../api/client.js";
import { filterQuery, href, listRoute, parseRoute, type ListFilters, type ListRoute, type Sort, type Source, type Suspect } from "../app/routes.js";
import { formStyles } from "../components/forms.js";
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
    const v = route.vehicle;
    return html`<div class="stack">
      <h1>${this.heading}</h1>
      <p class="actions">
        ${route.name === "drives"
          ? html`<a class="button" href=${href({ name: "suspects", vehicle: v })}>${t("list.suspects")}</a>`
          : html`<a class="button" href=${href({ name: "charge-new", vehicle: v })}>${t("list.addCharge")}</a>`}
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
      <summary class="text-link">${t("list.filters")}${filtered ? t("list.active") : ""}</summary>
      <form class="toolbar" @submit=${this.onFilter} aria-label=${t("list.filters")}>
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
      </form>
    </details>
    <p><a class="text-link" href=${`/v/${String(route.vehicle)}/${route.name}.csv${csvQuery ? `?${csvQuery}` : ""}`} download>
      ${t("list.csv")}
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
    const facts = "distance_km" in listing.totals ? driveTotalFacts(listing.totals) : chargeTotalFacts(listing.totals);
    const totals = listing.totals.count > 0
      ? html`<section class="card" aria-labelledby="totals"><h2 id="totals">${t("list.totals")}</h2>
          <ts-summary-strip .facts=${facts}></ts-summary-strip></section>`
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
    const next = listing.next;
    return html`${totals}
      <p class="muted" role="status">${t("list.shown", items.length, drives, route.before !== null)}</p>
      ${body}
      <nav class="pager" aria-label=${t("list.pages")}>
        <ul>
          ${route.before !== null
            ? html`<li><a class="button" href=${href({ ...route, before: null, beforeId: null })}>${t("list.first")}</a></li>`
            : nothing}
          ${next
            ? html`<li><a class="button" rel="next" href=${href({ ...route, before: next.before, beforeId: next.before_id })}>
                ${route.sort === "start" ? t("list.olderButton") : t("list.next")}</a></li>`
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
