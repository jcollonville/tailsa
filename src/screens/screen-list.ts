import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import type { Charge, Drive } from "../api/client.js";
import { href, type Route } from "../app/routes.js";
import "../components/ts-rows.js";
import { dayKey, dayLabel } from "../lib/format.js";
import { Screen, dayEnd, dayStart, localTimeZone, type Load } from "./common.js";

type ListRoute = Extract<Route, { name: "drives" | "charges" }>;

interface PageOf<T> {
  data: T[];
  page: number;
  per_page: number;
  total: number;
}

const PER_PAGE = 50;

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

/** Drives or charges of a vehicle, grouped by day, with a date filter and pages. */
export class ScreenList extends Screen {
  static override properties = { ...Screen.properties, route: { attribute: false }, load: { state: true } };

  declare route: ListRoute | null;
  declare load: Load<PageOf<Drive> | PageOf<Charge>>;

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

  async refresh() {
    const route = this.route;
    if (route === null) return;
    this.load = { state: "loading" };
    const query = {
      vehicle_id: route.vehicle,
      page: route.page,
      per_page: PER_PAGE,
      ...(route.from !== null ? { from: dayStart(route.from) } : {}),
      ...(route.to !== null ? { to: dayEnd(route.to) } : {}),
    };
    const load = await this.fetch<PageOf<Drive> | PageOf<Charge>>((api) =>
      route.name === "drives" ? api.drives(query) : api.charges(query),
    );
    if (route !== this.route) return;
    this.load = load;
    this.announceTitle(route.page > 1 ? `${this.heading}, page ${String(route.page)}` : this.heading);
  }

  override render() {
    const route = this.route;
    if (route === null) return nothing;
    return html`<div class="stack">
      <h1>${this.heading}</h1>
      ${this.filters(route)}
      ${this.show(this.load, this.heading, (page) => this.listing(route, page))}
    </div>`;
  }

  private filters(route: ListRoute) {
    const csv = new URLSearchParams();
    if (route.from !== null) csv.set("from", dayStart(route.from));
    if (route.to !== null) csv.set("to", dayEnd(route.to));
    const csvQuery = csv.toString();
    return html`<form class="toolbar" @submit=${this.onFilter} aria-label="Filtrer par date">
      <div class="field">
        <label for="from">Du</label>
        <input id="from" name="from" type="date" .value=${route.from ?? ""} />
      </div>
      <div class="field">
        <label for="to">Au</label>
        <input id="to" name="to" type="date" .value=${route.to ?? ""} />
      </div>
      <button type="submit" class="primary">Filtrer</button>
      ${route.from !== null || route.to !== null
        ? html`<a class="button" href=${href({ ...route, page: 1, from: null, to: null })}>Tout afficher</a>`
        : nothing}
      <a class="text-link" href=${`/v/${String(route.vehicle)}/${route.name}.csv${csvQuery ? `?${csvQuery}` : ""}`} download>
        Exporter en CSV
      </a>
    </form>`;
  }

  private readonly onFilter = (event: SubmitEvent) => {
    event.preventDefault();
    const route = this.route;
    if (route === null || !(event.target instanceof HTMLFormElement)) return;
    const form = new FormData(event.target);
    const day = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
    };
    const target = href({ ...route, page: 1, from: day("from"), to: day("to") });
    this.dispatchEvent(new CustomEvent("ts-navigate", { detail: target, bubbles: true, composed: true }));
  };

  private listing(route: ListRoute, page: PageOf<Drive> | PageOf<Charge>): TemplateResult {
    const timeZone = localTimeZone();
    const drives = route.name === "drives";
    if (page.data.length === 0) {
      return html`<p class="notice">${drives ? "Aucun trajet sur cette période." : "Aucune charge sur cette période."}</p>`;
    }
    const pages = Math.max(1, Math.ceil(page.total / page.per_page));
    const rows = drives
      ? groupByDay(page.data as Drive[], timeZone).map(
          (group) => html`<section class="day" aria-labelledby=${`d-${group.key}`}>
            <h2 id=${`d-${group.key}`}>${dayLabel(group.first, timeZone)}</h2>
            <ul>
              ${group.items.map(
                (drive) => html`<li>
                  <ts-drive-row .drive=${drive} time-zone=${timeZone}
                    href=${href({ name: "drive", vehicle: route.vehicle, id: drive.id })}></ts-drive-row>
                </li>`,
              )}
            </ul>
          </section>`,
        )
      : groupByDay(page.data as Charge[], timeZone).map(
          (group) => html`<section class="day" aria-labelledby=${`d-${group.key}`}>
            <h2 id=${`d-${group.key}`}>${dayLabel(group.first, timeZone)}</h2>
            <ul>
              ${group.items.map(
                (charge) => html`<li>
                  <ts-charge-row .charge=${charge} time-zone=${timeZone}
                    href=${href({ name: "charge", vehicle: route.vehicle, id: charge.id })}></ts-charge-row>
                </li>`,
              )}
            </ul>
          </section>`,
        );
    return html`<p class="muted" role="status">${String(page.total)} ${drives ? "trajets" : "charges"} · page ${String(page.page)} sur ${String(pages)}</p>
      ${rows}
      ${pages > 1
        ? html`<nav class="pager" aria-label="Pages">
            <ul>
              <li>${route.page > 1
                ? html`<a class="button" href=${href({ ...route, page: route.page - 1 })} rel="prev">Page précédente</a>`
                : nothing}</li>
              <li aria-current="page">Page ${String(route.page)} sur ${String(pages)}</li>
              <li>${route.page < pages
                ? html`<a class="button" href=${href({ ...route, page: route.page + 1 })} rel="next">Page suivante</a>`
                : nothing}</li>
            </ul>
          </nav>`
        : nothing}`;
  }
}

customElements.define("screen-list", ScreenList);

declare global {
  interface HTMLElementTagNameMap {
    "screen-list": ScreenList;
  }
}
