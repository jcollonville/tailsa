import { LitElement, css, html, nothing } from "lit";
import { shared } from "../theme/shared.js";

export interface Fact {
  label: string;
  value: string;
  /** Secondary line under the value, e.g. « min. 2,5 °C, max. 8,0 °C ». */
  detail?: string;
  /**
   * Spoken form of `value` when the visible text would be read poorly
   * (for example « +20 m / −10 m » → « montée 20 m, descente 10 m »).
   * The visible value is then hidden from assistive tech.
   */
  spoken?: string;
}

/** Row of labelled figures, as a description list. */
export class TsSummaryStrip extends LitElement {
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      dl {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
        gap: 12px;
        margin: 0;
      }
      div {
        min-width: 0;
      }
      dt {
        font-size: 0.8125rem;
        color: var(--ts-muted);
      }
      dd {
        margin: 2px 0 0;
        font-size: 1.125rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .detail {
        display: block;
        font-size: 0.8125rem;
        font-weight: 400;
        color: var(--ts-muted);
      }
    `,
  ];

  static override properties = { facts: { attribute: false } };

  declare facts: Fact[];

  constructor() {
    super();
    this.facts = [];
  }

  override render() {
    if (this.facts.length === 0) return nothing;
    return html`<dl>
      ${this.facts.map((fact) => html`<div>
          <dt>${fact.label}</dt>
          <dd>${fact.spoken
            ? html`<span aria-hidden="true">${fact.value}</span><span class="visually-hidden">${fact.spoken}</span>`
            : fact.value}${fact.detail ? html`<span class="detail">${fact.detail}</span>` : nothing}</dd>
        </div>`)}
    </dl>`;
  }
}

customElements.define("ts-summary-strip", TsSummaryStrip);

declare global {
  interface HTMLElementTagNameMap {
    "ts-summary-strip": TsSummaryStrip;
  }
}
