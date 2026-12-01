import { html, nothing, type PropertyValues } from "lit";
import type { ChargeDetail } from "../api/client.js";
import { href } from "../app/routes.js";
import "../components/ts-chart.js";
import "../components/ts-route-map.js";
import "../components/ts-summary-strip.js";
import { clock, dayLabel, duration, fmt, number, place, unit } from "../lib/format.js";
import { Screen, localTimeZone, type Load } from "./common.js";
import { hasData, timeChart } from "./series.js";

/** One charging session: figures, location and power, battery and voltage curves. */
export class ScreenCharge extends Screen {
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    charge: { type: Number },
    load: { state: true },
  };

  declare vehicle: number;
  declare charge: number;
  declare load: Load<ChargeDetail>;

  constructor() {
    super();
    this.vehicle = 0;
    this.charge = 0;
    this.load = { state: "loading" };
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("charge") || changed.has("api")) void this.refresh();
  }

  async refresh() {
    const id = this.charge;
    this.load = { state: "loading" };
    const load = await this.fetch((api) => api.charge(id));
    if (id !== this.charge) return;
    this.load = load;
    if (load.state === "ready") this.announceTitle(this.heading(load.data, localTimeZone()));
  }

  private heading(charge: ChargeDetail, timeZone: string): string {
    return `Charge du ${dayLabel(charge.start_at, timeZone).toLocaleLowerCase("fr")} à ${clock(charge.start_at, timeZone)}`;
  }

  override render() {
    return this.show(this.load, "Charge", (charge) => {
      const timeZone = localTimeZone();
      const where = place(charge.address, charge.geofence);
      const kind = charge.is_dc === true ? "Rapide (DC)" : charge.is_dc === false ? "Normale (AC)" : "—";
      const facts = [
        { label: "Énergie ajoutée", value: fmt.energy(charge.energy_added_kwh) },
        { label: "Énergie consommée", value: fmt.energy(charge.energy_used_kwh) },
        { label: "Durée", value: duration(charge.duration_s) },
        {
          label: "Batterie",
          value:
            typeof charge.start_battery_level === "number" && typeof charge.end_battery_level === "number"
              ? `${number(charge.start_battery_level, 0)} → ${fmt.percent(charge.end_battery_level)}`
              : "—",
        },
        {
          label: "Autonomie",
          value:
            typeof charge.start_rated_range_km === "number" && typeof charge.end_rated_range_km === "number"
              ? `${number(charge.start_rated_range_km, 0)} → ${unit(charge.end_rated_range_km, 0, "km")}`
              : "—",
        },
        { label: "Puissance max.", value: fmt.power(charge.max_power_kw) },
        { label: "Type", value: charge.charger_type ?? kind },
        { label: "Coût", value: fmt.money(charge.cost) },
        { label: "Température ext.", value: fmt.temperature(charge.outside_temp_avg_c) },
      ];
      const samples = charge.samples;
      const charts = [
        timeChart("Puissance", samples, [{ label: "Puissance", unit: "kW", decimals: 1, pick: (s) => s.charger_power_kw }], timeZone),
        timeChart("Batterie", samples, [{ label: "Batterie", unit: "%", decimals: 0, pick: (s) => s.battery_level }], timeZone),
        timeChart(
          "Tension et courant",
          samples,
          [
            { label: "Tension", unit: "V", decimals: 0, pick: (s) => s.charger_voltage },
            { label: "Courant", unit: "A", decimals: 0, pick: (s) => s.charger_current },
          ],
          timeZone,
        ),
      ].filter(hasData);
      const point =
        typeof charge.longitude === "number" && typeof charge.latitude === "number"
          ? ([charge.longitude, charge.latitude] as [number, number])
          : null;
      const v = charge.vehicle_id;
      return html`<div class="stack">
        <p><a class="text-link" href=${href({ name: "charges", vehicle: v, page: 1, from: null, to: null })}>← Toutes les charges</a></p>
        <h1>${this.heading(charge, timeZone)}</h1>
        <p>
          <strong>${where?.name ?? "Lieu inconnu"}</strong>${where?.detail ? html` <span class="muted">(${where.detail})</span>` : nothing}<br />
          <span class="muted">${clock(charge.start_at, timeZone)} → ${charge.end_at ? clock(charge.end_at, timeZone) : "en cours"}</span>
        </p>
        <section class="card" aria-labelledby="figures"><h2 id="figures">Chiffres</h2><ts-summary-strip .facts=${facts}></ts-summary-strip></section>
        <ts-route-map .point=${point} label="Lieu de la charge"></ts-route-map>
        ${charts.length > 0
          ? html`<section aria-labelledby="curves"><h2 id="curves">Courbes</h2>
              <div class="grid-2">${charts.map((chart) => html`<div class="card"><ts-chart .data=${chart}></ts-chart></div>`)}</div>
            </section>`
          : html`<p class="muted">Pas de mesures détaillées pour cette charge.</p>`}
        <p class="notice">
          Pour modifier le coût, le type ou supprimer cette charge, utilisez la
          <a href=${`/v/${String(v)}/charges/${String(charge.id)}`}>console</a>.
        </p>
      </div>`;
    });
  }
}

customElements.define("screen-charge", ScreenCharge);

declare global {
  interface HTMLElementTagNameMap {
    "screen-charge": ScreenCharge;
  }
}
