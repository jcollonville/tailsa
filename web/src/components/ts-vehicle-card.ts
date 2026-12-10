import { LitElement, css, html, nothing } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import { fmt } from "../lib/format.js";
import { carName, liveNote, monthFacts, scheduleText, statusLabel, updatedText } from "../lib/describe.js";
import type { Fact } from "./ts-summary-strip.js";
import type { Summary } from "../api/client.js";
import { shared } from "../theme/shared.js";
import "./ts-battery.js";
import "./ts-car-image.js";

/** Status chip tone; the label always carries the meaning, the colour only repeats it. */
const TONE: Record<Summary["status"], string> = {
  driving: "drive",
  charging: "charge",
  plugged: "charge",
  parked: "neutral",
  asleep: "neutral",
  offline: "warn",
  updating: "warn",
  unknown: "neutral",
};

/**
 * Fleet card of a vehicle: name and state, picture, battery and range, what is happening
 * now, then this month's distance and efficiency. The name links to the overview and the
 * link covers the whole card.
 */
export class TsVehicleCard extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      article {
        position: relative;
        display: grid;
        gap: var(--ts-space-3);
        padding: var(--ts-space-4);
        border-radius: var(--ts-radius-lg);
        transition:
          box-shadow 0.2s var(--ts-ease),
          transform 0.2s var(--ts-ease);
      }
      article:has(a:hover) {
        box-shadow: var(--ts-shadow-2);
      }
      article:has(a:active) {
        transform: scale(0.99);
      }
      .head {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
      }
      h2 {
        margin: 0;
        font-size: var(--ts-text-xl);
      }
      h2 a {
        color: inherit;
        text-decoration: none;
      }
      /* The name's link covers the whole card. */
      h2 a::after {
        content: "";
        position: absolute;
        inset: 0;
        border-radius: inherit;
      }
      h2 a:focus-visible {
        outline: none;
      }
      h2 a:focus-visible::after {
        outline: 3px solid var(--ts-focus);
        outline-offset: 2px;
      }
      .model {
        margin: 2px 0 0;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .chip {
        flex: none;
        font-weight: 600;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--ts-muted);
      }
      .chip.drive {
        background: var(--ts-drive-soft);
      }
      .chip.drive .dot {
        background: var(--ts-drive);
      }
      .chip.charge {
        background: var(--ts-charge-soft);
      }
      .chip.charge .dot {
        background: var(--ts-charge);
      }
      .chip.warn {
        background: var(--ts-dc-soft);
      }
      .chip.warn .dot {
        background: var(--ts-dc);
      }
      ts-car-image {
        max-width: 22rem;
        width: 100%;
        margin: 0 auto;
      }
      .reading {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 12px;
      }
      .soc {
        margin: 0;
        font-size: 2.75rem;
        font-weight: 600;
        letter-spacing: -0.045em;
        line-height: 0.95;
        font-variant-numeric: tabular-nums;
      }
      .range {
        margin: 0;
        text-align: right;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
      }
      .range strong {
        display: block;
        color: var(--ts-text);
        font-size: var(--ts-text-lg);
        font-variant-numeric: tabular-nums;
      }
      .note {
        margin: 0;
        font-size: var(--ts-text-sm);
      }
      .note .driving-value {
        font-weight: 700;
        font-size: 1.2em;
      }
      dl {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin: 0;
      }
      dl div {
        display: inline-flex;
        gap: 6px;
        align-items: baseline;
        min-height: 30px;
        padding: 4px 10px;
        border-radius: var(--ts-radius-pill);
        background: var(--ts-surface-2);
        font-size: var(--ts-text-sm);
      }
      dt {
        color: var(--ts-muted);
      }
      dd {
        margin: 0;
        font-weight: 550;
        font-variant-numeric: tabular-nums;
      }
      .updated {
        margin: 0;
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
      }
    `,
  ];

  static override properties = { summary: { attribute: false }, href: {} };

  declare summary: Summary | null;
  /** When set, the vehicle name links there (fleet view). */
  declare href: string;

  constructor() {
    super();
    this.summary = null;
    this.href = "";
  }

  override render() {
    const car = this.summary;
    if (car === null) return nothing;
    const charging = car.status === "charging";
    const name = carName(car);
    const drivingSpeed =
      car.status === "driving" && typeof car.live.speed_kmh === "number"
        ? html`<strong class="driving-value">${liveNote(car)}</strong>`
        : null;
    const note = drivingSpeed ?? liveNote(car) ?? scheduleText(car.schedule);
    const facts: Fact[] = [];
    if (typeof car.live.locked === "boolean") {
      facts.push({ label: t("live.doors"), value: car.live.locked ? t("live.locked") : t("live.unlocked") });
    }
    facts.push(...monthFacts(car.month).slice(0, 3));
    return html`<article class="card" aria-labelledby="name">
      <div class="head">
        <div>
          <h2 id="name">${this.href ? html`<a href=${this.href}>${name}</a>` : name}</h2>
          <p class="model">${car.trim ?? car.model ?? t("card.car")}</p>
        </div>
        <span class=${`chip ${TONE[car.status]}`}><span class="dot" aria-hidden="true"></span>${statusLabel(car.status)}</span>
      </div>
      ${car.image_url ? html`<ts-car-image .src=${car.image_url} .alt=${name}></ts-car-image>` : nothing}
      <div class="reading">
        <p class="soc">${typeof car.battery_pct === "number" ? html`${String(Math.round(car.battery_pct))}<span class="unit">%</span>` : "—"}</p>
        <p class="range"><strong>${fmt.distance(car.range_km)}</strong>${t("overview.range")}</p>
      </div>
      <ts-battery .level=${car.battery_pct ?? null} .limit=${car.limit_pct ?? null} .charging=${charging}></ts-battery>
      ${note ? html`<p class="note">${note}</p>` : nothing}
      <dl>${facts.map((fact) => html`<div><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}</dl>
      <p class="updated">${updatedText(car.updated_at)}</p>
    </article>`;
  }
}

customElements.define("ts-vehicle-card", TsVehicleCard);

declare global {
  interface HTMLElementTagNameMap {
    "ts-vehicle-card": TsVehicleCard;
  }
}
