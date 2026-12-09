import { LitElement, css, html, nothing } from "lit";
import { batteryBar } from "../lib/battery-bar.js";
import { cssom } from "../lib/cssom.js";
import { LocaleController, t } from "../i18n/i18n.js";
import { shared } from "../theme/shared.js";

/**
 * Battery level bar. The value is announced in text; the limit marker is decorative.
 * Widths go through the CSSOM (`cssom`), which the `style-src 'self'` policy allows.
 */
export class TsBattery extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      .bar {
        position: relative;
        height: 12px;
        border-radius: var(--ts-radius-pill);
        background: var(--ts-surface-2);
        overflow: hidden;
      }
      .fill {
        position: absolute;
        inset: 0 auto 0 0;
        border-radius: inherit;
        background: linear-gradient(90deg, color-mix(in srgb, var(--ts-accent) 70%, var(--ts-surface)), var(--ts-accent));
        transition: width 0.6s var(--ts-ease);
      }
      /* The car card: a slimmer bar, blue to violet, with a darker marker on a lighter hatching. */
      .slim {
        height: 8px;
      }
      .slim .fill {
        background: linear-gradient(90deg, var(--ts-accent), var(--ts-chart-3));
      }
      .slim.low .fill {
        background: var(--ts-danger);
      }
      .slim .limit {
        top: 0;
        bottom: 0;
        width: 2px;
        margin-left: -1px;
        border-radius: 0;
        opacity: 0.85;
      }
      .low .fill {
        background: var(--ts-danger);
      }
      .charging .fill {
        background:
          repeating-linear-gradient(
            115deg,
            transparent 0 10px,
            color-mix(in srgb, white 22%, transparent) 10px 20px
          ),
          linear-gradient(90deg, color-mix(in srgb, var(--ts-charge) 65%, var(--ts-surface)), var(--ts-charge));
        background-size:
          40px 100%,
          100% 100%;
        animation: flow 1.2s linear infinite;
      }
      /* Above the charge limit: the part the car will not fill. */
      .reserve {
        position: absolute;
        inset: 0 0 0 auto;
        background: repeating-linear-gradient(
          135deg,
          transparent 0 3px,
          color-mix(in srgb, var(--ts-text) 10%, transparent) 3px 5px
        );
      }
      .limit {
        position: absolute;
        top: 1px;
        bottom: 1px;
        width: 3px;
        margin-left: -1.5px;
        border-radius: 2px;
        background: var(--ts-text);
        opacity: 0.7;
      }
      @keyframes flow {
        to {
          background-position:
            40px 0,
            0 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .charging .fill {
          animation: none;
        }
      }
      @media (forced-colors: active) {
        .bar {
          border: 1px solid CanvasText;
        }
        .fill {
          background: Highlight;
        }
      }
    `,
  ];

  static override properties = {
    level: { type: Number },
    limit: { type: Number },
    charging: { type: Boolean },
    slim: { type: Boolean },
  };

  declare level: number | null;
  declare limit: number | null;
  declare charging: boolean;
  /** The card look: 8 px, blue to violet gradient. */
  declare slim: boolean;

  constructor() {
    super();
    this.level = null;
    this.limit = null;
    this.charging = false;
    this.slim = false;
  }

  override render() {
    const bar = batteryBar(this.level, this.limit);
    if (this.level === null || bar === null) return nothing;
    const pct = Math.min(100, Math.max(0, this.level));
    const tone = this.charging ? "charging" : pct <= 20 ? "low" : "";
    const label = `${t("battery.label", Math.round(pct))}${bar.limit !== null ? t("battery.limit", Math.round(bar.limit)) : ""}${this.charging ? t("battery.charging") : ""}`;
    return html`<div class=${`bar ${tone}${this.slim ? " slim" : ""}`} role="img" aria-label=${label}>
      ${bar.limit !== null ? html`<span class="reserve" ${cssom({ width: `${bar.reserve.toFixed(1)}%` })}></span>` : nothing}
      <span class="fill" ${cssom({ width: `${bar.fill.toFixed(1)}%` })}></span>
      ${bar.limit !== null ? html`<span class="limit" ${cssom({ left: `${bar.limit.toFixed(1)}%` })}></span>` : nothing}
    </div>`;
  }
}

customElements.define("ts-battery", TsBattery);

declare global {
  interface HTMLElementTagNameMap {
    "ts-battery": TsBattery;
  }
}
