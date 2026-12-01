import { html, nothing, type PropertyValues } from "lit";
import type { Bucket, Quality, TempBin } from "../api/client.js";
import { href, type Route } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { formStyles } from "../components/forms.js";
import "../components/ts-chart.js";
import "../components/ts-tabs.js";
import { duration, fmt, unit } from "../lib/format.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";
import { bucketLabel, bucketTitle, statsCharts } from "./stats-model.js";

type StatsRoute = Extract<Route, { name: "stats" }>;

/** Statistics by week, month or year: seven charts and the detailed table. */
export class ScreenStats extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    route: { attribute: false },
    load: { state: true },
    confirmation: { state: true },
  };

  declare route: StatsRoute | null;
  declare load: Load<{ buckets: Bucket[]; bins: TempBin[]; quality: Quality }>;
  declare confirmation: Confirmation | null;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.route = null;
    this.load = { state: "loading" };
    this.confirmation = null;
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("route") || changed.has("api")) void this.refresh();
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const route = this.route;
    if (route === null) return;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch(async (api) => {
      const [series, bins, quality] = await Promise.all([
        api.series(route.vehicle, route.period, route.count),
        api.temperatureBins(route.vehicle, route.period, route.count),
        api.quality(route.vehicle),
      ]);
      return { buckets: series.buckets, bins, quality };
    });
    if (route !== this.route) return;
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle("Statistiques");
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
      ${this.statusRegion()}
      ${this.show(this.load, "Statistiques", ({ buckets, bins, quality }) => {
        const timeZone = localTimeZone();
        const tools = this.tools(route, quality);
        if (buckets.length === 0) return html`<p class="notice">Pas encore de données sur cette période.</p>${tools}`;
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
          ${tools}`;
      })}
      ${confirmDialog(this, this.busy)}
    </div>`;
  }

  private tools(route: StatsRoute, quality: Quality) {
    const csv = new URLSearchParams({ period: route.period, count: String(route.count) });
    return html`<section class="card" aria-labelledby="quality">
        <h2 id="quality">Qualité des données</h2>
        <ul>
          <li>Trajets sans énergie : ${String(quality.drives_without_energy)}</li>
          <li>Charges sans énergie : ${String(quality.charges_without_energy)}</li>
          <li>Jours sans position GPS (30 derniers jours) : ${String(quality.gap_days)}</li>
        </ul>
        ${quality.points.length > 0
          ? html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="points-caption">
              <table>
                <caption id="points-caption">Positions GPS par source (30 derniers jours)</caption>
                <thead><tr><th scope="col">Source</th><th scope="col">Positions</th></tr></thead>
                <tbody>${quality.points.map((row) => html`<tr><th scope="row">${row.source}</th><td>${row.count.toLocaleString("fr-FR")}</td></tr>`)}</tbody>
              </table>
            </div>`
          : nothing}
      </section>
      <section class="card" aria-labelledby="stats-tools">
        <h2 id="stats-tools">Export et recalcul</h2>
        <div class="actions">
          <a class="button" href=${`/v/${String(route.vehicle)}/stats.csv?${csv.toString()}`} download>Exporter ces statistiques en CSV</a>
          <button type="button" ?disabled=${this.busy}
            @click=${(event: Event) => {
              this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
              this.confirmation = {
                title: "Recalculer tous les trajets ?",
                message: "Recalculer la distance et l'énergie de tous les trajets de cette voiture à partir des positions enregistrées ? Cela peut prendre un moment.",
                confirmLabel: "Recalculer",
                run: () => this.recompute(),
              };
            }}>Recalculer tous les trajets</button>
        </div>
      </section>`;
  }

  private async recompute() {
    const route = this.route;
    if (route === null) return;
    let count = 0;
    const failure = await this.perform(async (api) => {
      count = (await api.recomputeVehicle(route.vehicle)).drives;
    }, "");
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    this.notice = failure ?? `${String(count)} trajets recalculés.`;
    if (failure === null) await this.refresh({ quiet: true });
  }
}

customElements.define("screen-stats", ScreenStats);

declare global {
  interface HTMLElementTagNameMap {
    "screen-stats": ScreenStats;
  }
}
