import { LitElement, css, nothing, svg } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import { shared } from "../theme/shared.js";

/** Battery level bar. The value is announced in text; the limit marker is decorative. */
export class TsBattery extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      svg {
        display: block;
        width: 100%;
        height: 10px;
      }
      .track {
        fill: var(--ts-surface-2);
        stroke: var(--ts-control-border);
        stroke-width: 0.3;
      }
      .fill {
        fill: var(--ts-success);
      }
      .low .fill {
        fill: var(--ts-danger);
      }
      .charging .fill {
        fill: var(--ts-accent);
      }
      .limit {
        fill: var(--ts-text);
      }
    `,
  ];

  static override properties = {
    level: { type: Number },
    limit: { type: Number },
    charging: { type: Boolean },
  };

  declare level: number | null;
  declare limit: number | null;
  declare charging: boolean;

  constructor() {
    super();
    this.level = null;
    this.limit = null;
    this.charging = false;
  }

  override render() {
    const level = this.level;
    if (level === null || !Number.isFinite(level)) return nothing;
    const pct = Math.min(100, Math.max(0, level));
    const limit = this.limit;
    const tone = this.charging ? "charging" : pct <= 20 ? "low" : "";
    const label = `${t("battery.label", Math.round(pct))}${limit !== null && limit > 0 && limit < 100 ? t("battery.limit", Math.round(limit)) : ""}${this.charging ? t("battery.charging") : ""}`;
    return svg`<svg class=${tone} viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label=${label}>
      <rect class="track" width="100" height="8" rx="4"></rect>
      <rect class="fill" width=${Math.max(2, pct).toFixed(1)} height="8" rx="4"></rect>
      ${limit !== null && limit > 0 && limit < 100
        ? svg`<rect class="limit" x=${(limit - 0.4).toFixed(1)} y="0" width="0.8" height="8"></rect>`
        : nothing}
    </svg>`;
  }
}

customElements.define("ts-battery", TsBattery);

declare global {
  interface HTMLElementTagNameMap {
    "ts-battery": TsBattery;
  }
}
