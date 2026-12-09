import { css, html, nothing, svg, type PropertyValues } from "lit";
import type { Summary } from "../api/client.js";
import { icon } from "../components/icons.js";
import { t } from "../i18n/i18n.js";
import { updatedText } from "../lib/describe.js";
import { ago, number, unit } from "../lib/format.js";
import {
  LOW_BAR,
  MAX_SPREAD_BAR,
  ON_TARGET_BAR,
  RECOMMENDED_TOLERANCE_BAR,
  hasReadings,
  latestSeen,
  readingAge,
  wheelReadings,
  type TyreStatus,
  type WheelReading,
} from "../lib/tyres.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/**
 * The car seen from above, drawn here (Tesla's compositor has no top view). One outline serves
 * every body; the wheels take the colour of their state through CSS.
 */
function topView(readings: readonly WheelReading[]) {
  const wheel = (reading: WheelReading, x: number, y: number) =>
    svg`<rect class="wheel" data-status=${reading.status} x=${x} y=${y} width="22" height="50" rx="7" />`;
  const [fl, fr, rl, rr] = readings;
  return svg`<svg viewBox="0 0 200 400" aria-hidden="true" focusable="false">
    ${fl ? wheel(fl, 12, 64) : nothing}${fr ? wheel(fr, 166, 64) : nothing}
    ${rl ? wheel(rl, 12, 280) : nothing}${rr ? wheel(rr, 166, 280) : nothing}
    <path class="mirror" d="M31 138c-6-1-12 1-14 6l3 7c4 0 9-2 12-5z M169 138c6-1 12 1 14 6l-3 7c-4 0-9-2-12-5z" />
    <path class="body" d="M100 16c40 0 64 10 69 46 3 28 3 70 3 110v108c0 52-4 84-12 96-10 10-35 14-60 14s-50-4-60-14c-8-12-12-44-12-96V172c0-40 0-82 3-110 5-36 29-46 69-46z" />
    <path class="glass" d="M52 148c20-12 76-12 96 0l8 46H44z M44 276h112l-8 40c-18 10-78 10-96 0z" />
    <rect class="roof" x="44" y="198" width="112" height="76" rx="14" />
    <path class="line" d="M62 62c24-8 52-8 76 0 M70 354c20 6 40 6 60 0" />
  </svg>`;
}

/** Tyre pressures of one car: the car from above with each pressure at its wheel, then the detail per wheel. */
export class ScreenTyres extends Screen {
  static override styles = [
    ...Screen.styles,
    css`
      h1 {
        margin: 0;
      }
      .layout {
        display: grid;
        gap: var(--ts-gap);
        align-items: start;
      }
      .topview {
        position: relative;
        width: 100%;
        max-width: 24rem;
        margin: 0 auto;
        aspect-ratio: 1 / 0.92;
        padding: 0;
      }
      .topview svg {
        position: absolute;
        left: 25%;
        top: 0;
        width: 50%;
        height: 100%;
      }
      .body {
        fill: var(--ts-surface-2);
        stroke: var(--ts-control-border);
        stroke-width: 3;
      }
      .glass {
        fill: color-mix(in srgb, var(--ts-text) 18%, var(--ts-surface-2));
      }
      .roof {
        fill: var(--ts-surface);
        stroke: var(--ts-hairline);
        stroke-width: 2;
      }
      .line {
        fill: none;
        stroke: var(--ts-control-border);
        stroke-width: 2;
        stroke-linecap: round;
      }
      .mirror {
        fill: var(--ts-surface-2);
        stroke: var(--ts-control-border);
        stroke-width: 2;
      }
      .wheel {
        fill: var(--ts-control-border);
        stroke: var(--ts-surface);
        stroke-width: 2;
      }
      .wheel[data-status="ok"] {
        fill: var(--ts-success);
      }
      .wheel[data-status="low"] {
        fill: var(--ts-danger);
      }
      .wheel[data-status="uneven"],
      .wheel[data-status="alert"] {
        fill: var(--ts-warning);
      }
      .wheel[data-status="unknown"] {
        fill: none;
        stroke: var(--ts-muted);
        stroke-dasharray: 4 3;
      }
      .pill {
        position: absolute;
        width: 23%;
        display: grid;
        justify-items: center;
        gap: 0;
        padding: 6px 4px;
        border-radius: var(--ts-radius);
        border: 2px solid var(--ts-hairline);
        background: var(--ts-surface);
        box-shadow: var(--ts-shadow-1);
        text-align: center;
        font-variant-numeric: tabular-nums;
        transform: translateY(-50%);
      }
      .pill[data-wheel^="front"] {
        top: 22%;
      }
      .pill[data-wheel^="rear"] {
        top: 76%;
      }
      .pill[data-wheel$="left"] {
        left: 0;
      }
      .pill[data-wheel$="right"] {
        right: 0;
      }
      .pill strong {
        font-size: var(--ts-text-lg);
        line-height: 1.2;
      }
      .pill small {
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
      }
      .pill svg {
        position: static;
        width: 16px;
        height: 16px;
      }
      .pill[data-status="low"] {
        border-color: var(--ts-danger);
      }
      .pill[data-status="low"] svg {
        color: var(--ts-danger);
      }
      .pill[data-status="uneven"],
      .pill[data-status="alert"] {
        border-color: var(--ts-warning);
      }
      .pill[data-status="uneven"] svg,
      .pill[data-status="alert"] svg {
        color: var(--ts-warning);
      }
      .pill[data-status="ok"] svg {
        color: var(--ts-success);
      }
      ul.wheels {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--ts-space-2);
      }
      ul.wheels li {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: var(--ts-space-1) var(--ts-space-3);
        align-items: center;
        padding: var(--ts-space-3) var(--ts-pad);
        border-radius: var(--ts-radius);
        background: var(--ts-surface);
        border: 1px solid var(--ts-hairline);
        border-left-width: 4px;
      }
      ul.wheels li[data-status="low"] {
        border-left-color: var(--ts-danger);
      }
      ul.wheels li[data-status="uneven"],
      ul.wheels li[data-status="alert"] {
        border-left-color: var(--ts-warning);
      }
      ul.wheels .info {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      ul.wheels li[data-status="ok"] {
        border-left-color: var(--ts-success);
      }
      ul.wheels .name {
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      ul.wheels .value {
        grid-column: 2;
        font-size: var(--ts-text-xl);
        font-weight: 650;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      ul.wheels .state {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-weight: 600;
      }
      ul.wheels .state svg {
        width: 18px;
        height: 18px;
        flex: none;
      }
      li[data-status="low"] .state {
        color: var(--ts-danger);
      }
      li[data-status="uneven"] .state,
      li[data-status="alert"] .state {
        color: var(--ts-warning);
      }
      li[data-status="ok"] .state {
        color: var(--ts-success);
      }
      li[data-status="unknown"] .state {
        color: var(--ts-muted);
      }
      ul.wheels .gap,
      ul.wheels .reco,
      ul.wheels .seen {
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      ul.wheels .warning {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: var(--ts-text-sm);
        font-weight: 600;
        color: var(--ts-warning);
      }
      ul.wheels .warning[data-level="hard"] {
        color: var(--ts-danger);
      }
      ul.wheels .warning svg {
        width: 16px;
        height: 16px;
        flex: none;
      }
      .updated,
      .thresholds {
        margin: 0;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .empty,
      .stale {
        margin: 0;
      }
      @media (min-width: 900px) {
        .layout {
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        }
      }
    `,
  ];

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
    if (!quiet) this.load = this.seed(`summary:${String(vehicle)}`);
    const seeded = this.load.state === "ready";
    if (!quiet && seeded) this.announceTitle(t("tyres.title"));
    const load = await this.fetch((api) => api.summary(vehicle), `summary:${String(vehicle)}`);
    if (vehicle !== this.vehicle) return;
    this.load = this.settle(this.load, load, quiet || seeded);
    if (!quiet && !seeded) this.announceTitle(t("tyres.title"));
  }

  private statusLabel(status: TyreStatus): string {
    return t(`tyres.status.${status}`);
  }

  private pill(reading: WheelReading) {
    return html`<div class="pill" data-wheel=${reading.wheel} data-status=${reading.status}>
      ${reading.status === "ok" ? icon("check") : reading.status === "unknown" ? nothing : icon("triangle-alert")}
      <strong>${reading.bar === null ? "—" : number(reading.bar, 2)}</strong>
      <small>bar</small>
    </div>`;
  }

  private reco(reading: WheelReading) {
    const { recommended, vsRecommended } = reading;
    if (recommended === null) return nothing;
    const target = unit(recommended, 2, "bar");
    if (vsRecommended === null || Math.round(Math.abs(vsRecommended) * 100) <= Math.round(ON_TARGET_BAR * 100)) return html`<span class="reco">${t("tyres.reco.on", target)}</span>`;
    const gap = unit(Math.abs(vsRecommended), 2, "bar");
    return html`<span class="reco">${vsRecommended < 0 ? t("tyres.reco.below", target, gap) : t("tyres.reco.above", target, gap)}</span>`;
  }

  private row(reading: WheelReading) {
    const flagged = reading.status === "low" || reading.status === "uneven";
    return html`<li data-wheel=${reading.wheel} data-status=${reading.status}>
      <div class="info">
        <span class="name">${t(`tyres.wheel.${reading.wheel}`)}</span>
        <span class="state">${reading.status === "ok" ? icon("check") : reading.status === "unknown" ? icon("minus") : icon("triangle-alert")}${this.statusLabel(reading.status)}</span>
        ${reading.warning === null
          ? nothing
          : html`<span class="warning" data-level=${reading.warning}>${icon("triangle-alert")}${t(`tyres.warning.${reading.warning}`)}</span>`}
        ${flagged && reading.gap !== null && reading.gap > 0 ? html`<span class="gap">${t("tyres.gap", unit(reading.gap, 2, "bar"))}</span>` : nothing}
        ${this.reco(reading)}
        ${reading.seenAt === null ? nothing : html`<span class="seen">${t("tyres.seen", ago(reading.seenAt))}</span>`}
      </div>
      <span class="value">${reading.bar === null ? "—" : unit(reading.bar, 2, "bar")}</span>
    </li>`;
  }

  private thresholds(readings: readonly WheelReading[]): string {
    const spread = unit(MAX_SPREAD_BAR, 1, "bar");
    const low = unit(LOW_BAR, 1, "bar");
    const measured = readings.filter((reading) => reading.bar !== null);
    const withRecommended = measured.filter((reading) => reading.recommended !== null).length;
    if (withRecommended === 0) return t("tyres.thresholds", low, spread);
    const note = t("tyres.thresholdsReco", unit(RECOMMENDED_TOLERANCE_BAR, 1, "bar"), spread);
    return withRecommended < measured.length ? `${note} ${t("tyres.thresholdsFallback", low)}` : note;
  }

  override render() {
    return this.show(this.load, t("tyres.title"), (car) => {
      const tyres = car.live.tyres_bar ?? null;
      const readings = wheelReadings(tyres, car.live.tyres_detail ?? null);
      return html`<div class="stack">
        <h1>${t("tyres.title")}</h1>
        <p class="updated">${updatedText(car.updated_at)}</p>
        ${hasReadings(tyres)
          ? html`${readingAge(latestSeen(readings) ?? car.updated_at, Date.now()) === "stale" ? html`<p class="notice stale" role="status">${t("tyres.stale")}</p>` : nothing}
              <div class="layout">
                <div class="topview" aria-hidden="true">${topView(readings)}${readings.map((reading) => this.pill(reading))}</div>
                <div class="stack">
                  <ul class="wheels">${readings.map((reading) => this.row(reading))}</ul>
                  <p class="thresholds">${this.thresholds(readings)}</p>
                </div>
              </div>`
          : html`<p class="notice empty" role="status">${t("tyres.empty")}</p>`}
      </div>`;
    });
  }
}

customElements.define("screen-tyres", ScreenTyres);

declare global {
  interface HTMLElementTagNameMap {
    "screen-tyres": ScreenTyres;
  }
}
