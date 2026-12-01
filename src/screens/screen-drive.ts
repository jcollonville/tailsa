import { html, nothing, type PropertyValues } from "lit";
import type { DriveDetail } from "../api/client.js";
import { href } from "../app/routes.js";
import "../components/ts-chart.js";
import "../components/ts-route-map.js";
import type { LngLat } from "../components/ts-route-map.js";
import "../components/ts-summary-strip.js";
import { clock, dayLabel, duration, efficiency, fmt, number, place, unit } from "../lib/format.js";
import { Screen, localTimeZone, type Load } from "./common.js";
import { hasData, timeChart } from "./series.js";

/** One drive: figures, route map and speed, altitude, power and battery curves. */
export class ScreenDrive extends Screen {
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    drive: { type: Number },
    load: { state: true },
  };

  declare vehicle: number;
  declare drive: number;
  declare load: Load<DriveDetail>;

  constructor() {
    super();
    this.vehicle = 0;
    this.drive = 0;
    this.load = { state: "loading" };
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("drive") || changed.has("api")) void this.refresh();
  }

  async refresh() {
    const id = this.drive;
    this.load = { state: "loading" };
    const load = await this.fetch((api) => api.drive(id, 600));
    if (id !== this.drive) return;
    this.load = load;
    if (load.state === "ready") this.announceTitle(this.heading(load.data, localTimeZone()));
  }

  private heading(drive: DriveDetail, timeZone: string): string {
    return `Trajet du ${dayLabel(drive.start_at, timeZone).toLocaleLowerCase("fr")} à ${clock(drive.start_at, timeZone)}`;
  }

  override render() {
    return this.show(this.load, "Trajet", (drive) => {
      const timeZone = localTimeZone();
      const from = place(drive.start_address, drive.start_geofence);
      const to = place(drive.end_address, drive.end_geofence);
      const wh = efficiency(drive.energy_used_kwh, drive.distance_km);
      const rangeUsed =
        typeof drive.start_rated_range_km === "number" && typeof drive.end_rated_range_km === "number"
          ? drive.start_rated_range_km - drive.end_rated_range_km
          : null;
      const facts = [
        { label: "Distance", value: fmt.distance(drive.distance_km) },
        { label: "Durée", value: duration(drive.duration_s) },
        { label: "Énergie", value: fmt.energy(drive.energy_used_kwh) },
        { label: "Consommation", value: wh === null ? "—" : fmt.whPerKm(wh) },
        { label: "Vitesse moyenne", value: fmt.speed(drive.avg_speed_kmh) },
        { label: "Vitesse max.", value: fmt.speed(drive.max_speed_kmh) },
        {
          label: "Batterie",
          value:
            typeof drive.start_battery_level === "number" && typeof drive.end_battery_level === "number"
              ? `${number(drive.start_battery_level, 0)} → ${fmt.percent(drive.end_battery_level)}`
              : "—",
        },
        { label: "Autonomie utilisée", value: fmt.distance(rangeUsed) },
        { label: "Dénivelé", value: `+${unit(drive.elevation_gain_m, 0, "m")} / −${unit(drive.elevation_loss_m, 0, "m")}` },
        { label: "Puissance max.", value: fmt.power(drive.max_power_kw) },
        { label: "Température ext.", value: fmt.temperature(drive.outside_temp_avg_c) },
        { label: "Température int.", value: fmt.temperature(drive.inside_temp_avg_c) },
      ];
      const route: LngLat[] = drive.route.map((point) => [point.longitude, point.latitude]);
      const charts = [
        timeChart("Vitesse", drive.series, [{ label: "Vitesse", unit: "km/h", decimals: 0, pick: (s) => s.speed_kmh }], timeZone),
        timeChart("Altitude", drive.series, [{ label: "Altitude", unit: "m", decimals: 0, pick: (s) => s.elevation_m }], timeZone),
        timeChart("Puissance", drive.series, [{ label: "Puissance", unit: "kW", decimals: 0, pick: (s) => s.power_kw }], timeZone),
        timeChart("Batterie", drive.series, [{ label: "Batterie", unit: "%", decimals: 0, pick: (s) => s.battery_level }], timeZone),
      ].filter(hasData);
      const v = drive.vehicle_id;
      return html`<div class="stack">
        <p><a class="text-link" href=${href({ name: "drives", vehicle: v, page: 1, from: null, to: null })}>← Tous les trajets</a></p>
        <h1>${this.heading(drive, timeZone)}</h1>
        <p>
          <strong>De</strong> ${from?.name ?? "lieu inconnu"}${from?.detail ? html` <span class="muted">(${from.detail})</span>` : nothing}<br />
          <strong>À</strong> ${drive.end_at ? (to?.name ?? "lieu inconnu") : "en route"}${to?.detail && drive.end_at ? html` <span class="muted">(${to.detail})</span>` : nothing}<br />
          <span class="muted">${clock(drive.start_at, timeZone)} → ${drive.end_at ? clock(drive.end_at, timeZone) : "en cours"}</span>
        </p>
        <section class="card" aria-labelledby="figures"><h2 id="figures">Chiffres</h2><ts-summary-strip .facts=${facts}></ts-summary-strip></section>
        <ts-route-map .route=${route} label="Carte du trajet"></ts-route-map>
        ${charts.length > 0
          ? html`<section aria-labelledby="curves"><h2 id="curves">Courbes</h2>
              <div class="grid-2">${charts.map((chart) => html`<div class="card"><ts-chart .data=${chart}></ts-chart></div>`)}</div>
            </section>`
          : html`<p class="muted">Pas de mesures détaillées pour ce trajet.</p>`}
        <p class="notice">
          Pour modifier les notes ou les lieux, découper, fusionner, recalculer ou supprimer ce trajet, utilisez la
          <a href=${`/v/${String(v)}/drives/${String(drive.id)}`}>console</a>.
        </p>
      </div>`;
    });
  }
}

customElements.define("screen-drive", ScreenDrive);

declare global {
  interface HTMLElementTagNameMap {
    "screen-drive": ScreenDrive;
  }
}
