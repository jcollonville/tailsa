import { html, nothing, type PropertyValues } from "lit";
import type { Summary, Vehicle } from "../api/client.js";
import { href } from "../app/routes.js";
import "../components/ts-summary-strip.js";
import "../components/ts-vehicle-card.js";
import { t } from "../i18n/i18n.js";
import { carName, monthFacts, noticeText } from "../lib/describe.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/** Fleet home: one card per vehicle the user can see. */
export class ScreenFleet extends Screen {
  static override properties = { ...Screen.properties, vehicles: { attribute: false }, load: { state: true } };

  declare vehicles: Vehicle[];
  declare load: Load<Summary[]>;

  constructor() {
    super();
    this.vehicles = [];
    this.load = { state: "loading" };
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicles") || changed.has("api")) void this.refresh();
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const ids = this.vehicles.map((vehicle) => vehicle.id);
    const load = await this.fetch((api) => Promise.all(ids.map((id) => api.summary(id))));
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle(t("fleet.title"));
  }

  override render() {
    return this.show(this.load, t("fleet.title"), (cars) => html`<div class="stack">
      <h1>${t("fleet.title")}</h1>
      ${cars.length === 0 ? html`<p class="notice">${t("fleet.empty")} <a href="/connection">${t("fleet.emptyLink")}</a>.</p>` : nothing}
      <ul class="grid-2 plain">
        ${cars.map(
          (car) => html`<li class="stack">
            <ts-vehicle-card .summary=${car} href=${href({ name: "overview", vehicle: car.id })}></ts-vehicle-card>
            ${car.telemetry_notice ? html`<p class=${car.telemetry_notice.alert ? "notice alert" : "notice"}>${noticeText(car.telemetry_notice)}</p>` : nothing}
            <div class="card"><h2>${t("fleet.month", carName(car))}</h2><ts-summary-strip .facts=${monthFacts(car.month)}></ts-summary-strip></div>
          </li>`,
        )}
      </ul>
    </div>`);
  }
}

customElements.define("screen-fleet", ScreenFleet);

declare global {
  interface HTMLElementTagNameMap {
    "screen-fleet": ScreenFleet;
  }
}
