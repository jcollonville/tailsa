import { html, nothing, type PropertyValues } from "lit";
import type { Bucket, TempBin } from "../api/client.js";
import { href, type Route } from "../app/routes.js";
import "../components/ts-chart.js";
import "../components/ts-tabs.js";
import { duration, fmt, unit } from "../lib/format.js";
import { Screen, localTimeZone, type Load } from "./common.js";
import { bucketLabel, bucketTitle, statsCharts } from "./stats-model.js";

type StatsRoute = Extract<Route, { name: "stats" }>;

/** Statistics by week, month or year: seven charts and the detailed table. */
export class ScreenStats extends Screen {
  static override properties = { ...Screen.properties, route: { attribute: false }, load: { state: true } };

  declare route: StatsRoute | null;
  declare load: Load<{ buckets: Bucket[]; bins: TempBin[] }>;

  constructor() {
    super();
    this.route = null;
    this.load = { state: "loading" };
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("route") || changed.has("api")) void this.refresh();
  }

  async refresh() {
    const route = this.route;
    if (route === null) return;
    this.load = { state: "loading" };
    const load = await this.fetch(async (api) => {
      const [series, bins] = await Promise.all([
        api.series(route.vehicle, route.period, route.count),
        api.temperatureBins(route.vehicle, route.period, route.count),
      ]);
      return { buckets: series.buckets, bins };
    });
    if (route !== this.route) return;
    this.load = load;
    this.announceTitle("Statistiques");
  }

  override render() {
    const route = this.route;
    if (route === null) return nothing;
    const periods = (["week", "month", "year"] as const).map((period) => ({
      label: period === "week" ? "Semaine" : period === "month" ? "Mois" : "Année",
      href: href({ name: "stats", vehicle: route.vehicle, period, count: period === "year" ? 5 : 12 }),
      current: period === route.period,
    }));
    return html`<div class="stack">
      <h1>Statistiques</h1>
      <ts-tabs label="Regroupement" current-kind="true" .items=${periods}></ts-tabs>
      ${this.show(this.load, "Statistiques", ({ buckets, bins }) => {
        const timeZone = localTimeZone();
        if (buckets.length === 0) return html`<p class="notice">Pas encore de données sur cette période.</p>`;
        const charts = statsCharts(buckets, bins, route.period, timeZone);
        const rows = [...buckets].reverse();
        return html`<div class="grid-2">
            ${charts.map((chart) => html`<div class="card"><ts-chart .data=${chart}></ts-chart></div>`)}
          </div>
          <section class="card" aria-labelledby="detail">
            <h2 id="detail">Détail</h2>
            <div class="table-wrap" tabindex="0" role="region" aria-labelledby="detail">
              <table>
                <thead>
                  <tr>
                    <th scope="col">${bucketTitle(route.period)}</th>
                    <th scope="col">Distance</th>
                    <th scope="col">Trajets</th>
                    <th scope="col">Temps de conduite</th>
                    <th scope="col">Énergie consommée</th>
                    <th scope="col">Consommation</th>
                    <th scope="col">Énergie chargée</th>
                    <th scope="col">Part DC</th>
                    <th scope="col">Coût</th>
                    <th scope="col">Coût au km</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(
                    (b) => html`<tr>
                      <th scope="row">${bucketLabel(b.start, route.period, timeZone)}</th>
                      <td>${fmt.distance(b.distance_km)}</td>
                      <td>${String(b.drive_count)}</td>
                      <td>${duration(b.drive_duration_s)}</td>
                      <td>${fmt.energy(b.energy_used_kwh)}</td>
                      <td>${fmt.whPerKm(b.wh_per_km)}</td>
                      <td>${fmt.energy(b.energy_charged_kwh)}</td>
                      <td>${fmt.percent(b.dc_share_pct)}</td>
                      <td>${fmt.money(b.charge_cost)}</td>
                      <td>${unit(b.cost_per_km, 3, "€/km")}</td>
                    </tr>`,
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <p class="notice">
            La qualité des données, l'export CSV et le recalcul restent pour l'instant dans la
            <a href=${`/v/${String(route.vehicle)}/stats`}>console</a>.
          </p>`;
      })}
    </div>`;
  }
}

customElements.define("screen-stats", ScreenStats);

declare global {
  interface HTMLElementTagNameMap {
    "screen-stats": ScreenStats;
  }
}
