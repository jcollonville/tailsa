import { html, nothing, type PropertyValues } from "lit";
import type { Summary } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import "../components/ts-mini-map.js";
import "../components/ts-rows.js";
import "../components/ts-summary-strip.js";
import "../components/ts-vehicle-card.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/** Vehicle overview: hero card, position, last drive and charge, month totals. */
export class ScreenOverview extends Screen {
  static override properties = { ...Screen.properties, vehicle: { type: Number }, load: { state: true } };

  declare vehicle: number;
  declare load: Load<Summary>;

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle") || changed.has("api")) void this.refresh();
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const vehicle = this.vehicle;
    const load = await this.fetch((api) => api.summary(vehicle));
    if (vehicle !== this.vehicle) return;
    this.load = this.settle(this.load, load, quiet);
    if (!quiet && load.state === "ready") this.announceTitle(load.data.name);
  }

  override render() {
    return this.show(this.load, "Vue d'ensemble", (car) => {
      const v = this.vehicle;
      return html`<div class="stack">
        <h1 class="visually-hidden">${car.name} : vue d'ensemble</h1>
        ${car.telemetry_notice ? this.telemetryNotice(car.telemetry_notice) : nothing}
        ${car.last_error ? html`<p class="notice alert" role="alert"><strong>Erreur :</strong> ${car.last_error}</p>` : nothing}
        <div class="grid-2">
          <ts-vehicle-card .summary=${car}></ts-vehicle-card>
          <section class="card" aria-labelledby="where">
            <h2 id="where">Position</h2>
            <ts-mini-map .model=${car.mini_map}></ts-mini-map>
            ${car.place
              ? html`<p><strong>${car.place.name}</strong>${car.place.detail ? html`<br /><span class="muted">${car.place.detail}</span>` : nothing}</p>`
              : html`<p class="muted">Position inconnue</p>`}
          </section>
        </div>
        <div class="grid-2">
          <ts-recent-card
            heading="Dernier trajet"
            empty="Aucun trajet enregistré."
            .recent=${car.last_drive ?? null}
            href=${car.last_drive ? href({ name: "drive", vehicle: v, id: car.last_drive.id }) : ""}
            list-href=${href(listRoute("drives", v))}
            list-label="Tous les trajets"
          ></ts-recent-card>
          <ts-recent-card
            heading="Dernière charge"
            empty="Aucune charge enregistrée."
            .recent=${car.last_charge ?? null}
            href=${car.last_charge ? href({ name: "charge", vehicle: v, id: car.last_charge.id }) : ""}
            list-href=${href(listRoute("charges", v))}
            list-label="Toutes les charges"
          ></ts-recent-card>
        </div>
        ${car.month.length > 0
          ? html`<section class="card" aria-labelledby="month">
              <h2 id="month">Ce mois-ci</h2>
              <ts-summary-strip .facts=${car.month}></ts-summary-strip>
            </section>`
          : nothing}
      </div>`;
    });
  }

  private telemetryNotice(notice: NonNullable<Summary["telemetry_notice"]>) {
    return html`<p class=${notice.alert ? "notice alert" : "notice"} role=${notice.alert ? "alert" : "status"}>
      ${notice.alert ? html`<strong>Attention :</strong> ` : nothing}${notice.text}
    </p>`;
  }
}

customElements.define("screen-overview", ScreenOverview);

declare global {
  interface HTMLElementTagNameMap {
    "screen-overview": ScreenOverview;
  }
}
