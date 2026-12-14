import { css, html, nothing, type PropertyValues } from "lit";
import type { Bucket, Quality, TempBin } from "../api/client.js";
import { href, type Route } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { formStyles } from "../components/forms.js";
import "../components/ts-chart.js";
import "../components/ts-tabs.js";
import { duration, fmt, number, unit } from "../lib/format.js";
import { t } from "../i18n/i18n.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";
import { bucketLabel, bucketTitle, statsCharts } from "./stats-model.js";
import { detailStyles } from "./detail-styles.js";
import { icon } from "../components/icons.js";

type StatsRoute = Extract<Route, { name: "stats" }>;

/** Statistics by week, month or year: the latest period at a glance, seven charts, then the detailed table. */
export class ScreenStats extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    detailStyles,
    css`
      ts-tabs {
        display: block;
      }
      .current h2 {
        display: grid;
        gap: 2px;
        margin: 0 0 var(--ts-space-4);
      }
      .current dd {
        font-size: var(--ts-text-xl);
      }
      .delta {
        display: block;
        margin-top: 2px;
        font-size: var(--ts-text-xs);
        font-weight: 550;
        color: var(--ts-muted);
      }
      .delta.good {
        color: var(--ts-success);
      }
      .delta.bad {
        color: var(--ts-danger);
      }
      details.fold ul {
        padding-left: 1.2em;
      }
    `,
  ];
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
    const key = `stats:${href(route)}`;
    if (!quiet) this.load = this.seed(key);
    const seeded = this.load.state === "ready";
    if (!quiet && seeded) this.announceTitle(t("stats.title"));
    const load = await this.fetch(async (api) => {
      const [series, bins, quality] = await Promise.all([
        api.series(route.vehicle, route.period, route.count),
        api.temperatureBins(route.vehicle, route.period, route.count),
        api.quality(route.vehicle),
      ]);
      return { buckets: series.buckets, bins, quality };
    }, key);
    if (route !== this.route) return;
    this.load = this.settle(this.load, load, quiet || seeded);
    if (!quiet && !seeded) this.announceTitle(t("stats.title"));
  }

  override render() {
    const route = this.route;
    if (route === null) return nothing;
    const periods = (["week", "month", "year"] as const).map((period) => ({
      label: period === "week" ? t("stats.week") : period === "month" ? t("stats.month") : t("stats.year"),
      href: href({ name: "stats", vehicle: route.vehicle, period, count: period === "year" ? 5 : 12 }),
      current: period === route.period,
    }));
    return html`<div class="stack">
      <h1>${t("stats.title")}</h1>
      <ts-tabs label=${t("stats.grouping")} current-kind="true" .items=${periods}></ts-tabs>
      ${this.statusRegion()}
      ${this.show(this.load, t("stats.title"), ({ buckets, bins, quality }) => {
        const timeZone = localTimeZone();
        const tools = this.tools(route, quality);
        if (buckets.length === 0) return html`<p class="notice">${t("stats.empty")}</p>${tools}`;
        const charts = statsCharts(buckets, bins, route.period, timeZone);
        const rows = [...buckets].reverse();
        return html`${this.current(buckets, route.period, timeZone)}
          <div class="grid-2">
            ${charts.map((chart) => html`<div class="card"><ts-chart .data=${chart}></ts-chart></div>`)}
          </div>
          <details class="card fold">
            <summary><span class="tile" aria-hidden="true">${icon("calendar")}</span><h2 id="detail">${t("stats.detail")}</h2></summary>
            <div class="table-wrap" tabindex="0" role="region" aria-labelledby="detail">
              <table>
                <thead>
                  <tr>
                    <th scope="col">${bucketTitle(route.period)}</th>
                    <th scope="col">${t("stats.distance")}</th>
                    <th scope="col">${t("stats.drives")}</th>
                    <th scope="col">${t("stats.driveTime")}</th>
                    <th scope="col">${t("stats.energyUsed")}</th>
                    <th scope="col">${t("stats.consumption")}</th>
                    <th scope="col">${t("stats.energyCharged")}</th>
                    <th scope="col">${t("stats.dcShare")}</th>
                    <th scope="col">${t("stats.cost")}</th>
                    <th scope="col">${t("stats.costPerKm")}</th>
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
          </details>
          ${tools}`;
      })}
      ${confirmDialog(this, this.busy)}
    </div>`;
  }

  /** The latest period at a glance, each figure against the period before. */
  private current(buckets: Bucket[], period: StatsRoute["period"], timeZone: string) {
    // The newest bucket is the period still running: show the last complete one, against the one before.
    const last = buckets.length > 1 ? buckets.at(-2) : buckets.at(-1);
    if (last === undefined) return nothing;
    const before = buckets.length > 2 ? (buckets.at(-3) ?? null) : null;
    const delta = (now: number | null | undefined, then: number | null | undefined, lowerIsBetter = false) => {
      if (typeof now !== "number" || typeof then !== "number" || then === 0) return nothing;
      const change = ((now - then) / Math.abs(then)) * 100;
      if (!Number.isFinite(change) || Math.abs(change) < 0.5) return nothing;
      const tone = lowerIsBetter ? (change < 0 ? "good" : "bad") : "";
      return html`<small class=${`delta ${tone}`}
        ><span aria-hidden="true">${change > 0 ? "↑" : "↓"}</span> ${t("stats.change", fmt.percent(Math.abs(change)), change > 0)}</small
      >`;
    };
    const items = [
      { label: t("stats.distance"), value: fmt.distance(last.distance_km), delta: delta(last.distance_km, before?.distance_km) },
      { label: t("stats.consumption"), value: fmt.whPerKm(last.wh_per_km), delta: delta(last.wh_per_km, before?.wh_per_km, true) },
      { label: t("stats.energyCharged"), value: fmt.energy(last.energy_charged_kwh), delta: delta(last.energy_charged_kwh, before?.energy_charged_kwh) },
      { label: t("stats.cost"), value: fmt.money(last.charge_cost), delta: delta(last.charge_cost, before?.charge_cost, true) },
    ];
    return html`<section class="card current" aria-labelledby="current">
      <h2 id="current"><span class="eyebrow">${t("stats.latest")}</span>${bucketLabel(last.start, period, timeZone)}</h2>
      <dl class="stats">
        ${items.map((item) => html`<div><dt>${item.label}</dt><dd>${item.value}${item.delta}</dd></div>`)}
      </dl>
    </section>`;
  }

  private tools(route: StatsRoute, quality: Quality) {
    const csv = new URLSearchParams({ period: route.period, count: String(route.count) });
    return html`<details class="card fold">
        <summary><span class="tile" aria-hidden="true">${icon("activity")}</span><h2 id="quality">${t("stats.quality")}</h2></summary>
        <ul>
          <li>${t("stats.drivesNoEnergy", quality.drives_without_energy)}</li>
          <li>${t("stats.chargesNoEnergy", quality.charges_without_energy)}</li>
          <li>${t("stats.gapDays", quality.gap_days)}</li>
        </ul>
        ${quality.points.length > 0
          ? html`<div class="table-wrap" tabindex="0" role="region" aria-labelledby="points-caption">
              <table>
                <caption id="points-caption">${t("stats.points")}</caption>
                <thead><tr><th scope="col">${t("stats.source")}</th><th scope="col">${t("stats.positions")}</th></tr></thead>
                <tbody>${quality.points.map((row) => html`<tr><th scope="row">${row.source}</th><td>${number(row.count, 0)}</td></tr>`)}</tbody>
              </table>
            </div>`
          : nothing}
      </details>
      <details class="card fold">
        <summary><span class="tile" aria-hidden="true">${icon("sliders")}</span><h2 id="stats-tools">${t("stats.tools")}</h2></summary>
        <div class="actions">
          <a class="button" href=${`/v/${String(route.vehicle)}/stats.csv?${csv.toString()}`} download>${t("stats.export")}</a>
          <button type="button" ?disabled=${this.locked}
            @click=${(event: Event) => {
              this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
              this.confirmation = {
                title: t("stats.recomputeTitle"),
                message: t("stats.recomputeMessage"),
                confirmLabel: t("stats.recompute"),
                run: () => this.recompute(),
              };
            }}>${t("stats.recomputeAll")}</button>
        </div>
      </details>`;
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
    this.notice = failure ?? t("stats.recomputed", count);
    if (failure === null) await this.refresh({ quiet: true });
  }
}

customElements.define("screen-stats", ScreenStats);

declare global {
  interface HTMLElementTagNameMap {
    "screen-stats": ScreenStats;
  }
}
