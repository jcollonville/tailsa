import { LitElement, css, html, nothing } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import { fmt } from "../lib/format.js";
import { carFacts, carName, liveNote, scheduleText, statusLabel, updatedText } from "../lib/describe.js";
import type { Summary } from "../api/client.js";
import { shared } from "../theme/shared.js";
import "./ts-battery.js";
import "./ts-car-image.js";

/** Status chip tone; the label always carries the meaning, the colour only repeats it. */
const TONE: Record<Summary["status"], string> = {
  driving: "accent",
  charging: "success",
  plugged: "success",
  parked: "neutral",
  asleep: "neutral",
  offline: "warning",
  updating: "warning",
  unknown: "neutral",
};

/** Hero card of a vehicle: name, status, picture, battery, range, facts. */
export class TsVehicleCard extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      .head {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
        flex-wrap: wrap;
      }
      .eyebrow {
        margin: 0;
      }
      h2 {
        margin: 0;
        font-size: var(--ts-text-2xl);
        font-weight: 500;
        letter-spacing: -0.01em;
      }
      h2 a {
        color: inherit;
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        background: var(--ts-surface-2);
        font-size: var(--ts-text-sm);
        font-weight: 500;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--ts-muted);
      }
      .accent .dot {
        background: var(--ts-accent);
      }
      .success .dot {
        background: var(--ts-success);
      }
      .warning .dot {
        background: var(--ts-warning);
      }
      .schedule {
        margin: 4px 0 0;
        font-size: 0.875rem;
        text-align: right;
      }
      .energy {
        display: flex;
        gap: 24px;
        margin: 8px 0;
      }
      .energy p {
        margin: 0;
        display: flex;
        flex-direction: column;
      }
      .figure {
        font-size: var(--ts-text-figure);
      }
      .note {
        margin: 8px 0 0;
      }
      dl {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
        gap: 8px 16px;
        margin: 12px 0 0;
      }
      dt {
        font-size: 0.8125rem;
        color: var(--ts-muted);
      }
      dd {
        margin: 0;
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
    const model = car.model ?? t("card.car");
    const charging = car.status === "charging";
    const name = carName(car);
    const schedule = scheduleText(car.schedule);
    const note = liveNote(car);
    const facts = carFacts(car);
    return html`<article class="card" aria-labelledby="name">
      <div class="head">
        <div>
          <p class="eyebrow muted">${car.trim ? `${model} · ${car.trim}` : model}</p>
          <h2 id="name">${this.href ? html`<a href=${this.href}>${name}</a>` : name}</h2>
        </div>
        <div>
          <span class=${`chip ${TONE[car.status]}`}><span class="dot" aria-hidden="true"></span>${statusLabel(car.status)}</span>
          ${schedule ? html`<p class="schedule muted">${schedule}</p>` : nothing}
        </div>
      </div>
      <ts-car-image .src=${car.image_url ?? ""} .alt=${name}></ts-car-image>
      <div class="energy">
        <p><span class="figure">${typeof car.battery_pct === "number" ? `${String(Math.round(car.battery_pct))} %` : "—"}</span><span class="muted">${t("card.battery")}</span></p>
        <p><span class="figure">${fmt.distance(car.range_km)}</span><span class="muted">${t("card.range")}</span></p>
      </div>
      <ts-battery .level=${car.battery_pct ?? null} .limit=${car.limit_pct ?? null} .charging=${charging}></ts-battery>
      ${note ? html`<p class="note">${note}</p>` : nothing}
      ${facts.length > 0
        ? html`<dl>${facts.map((fact) => html`<div><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}</dl>`
        : nothing}
      <p class="muted">${updatedText(car.updated_at)}</p>
    </article>`;
  }
}

customElements.define("ts-vehicle-card", TsVehicleCard);

declare global {
  interface HTMLElementTagNameMap {
    "ts-vehicle-card": TsVehicleCard;
  }
}
