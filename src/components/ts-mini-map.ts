import { LitElement, css, nothing, svg } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import { scaleLabel } from "../lib/describe.js";
import type { Schemas } from "../api/client.js";
import { shared } from "../theme/shared.js";

export type MiniMapModel = Schemas["MiniMapModel"];

/** Schematic position map drawn by the server (roads around the car), no tiles. */
export class TsMiniMap extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      /* A set height crops the drawing evenly around its centre, where the car is. */
      svg {
        display: block;
        width: 100%;
        height: var(--mini-map-height, auto);
        border-radius: var(--mini-map-radius, 12px);
      }
      .bg {
        fill: var(--ts-surface-2);
      }
      .road {
        fill: none;
        stroke: var(--ts-muted);
        stroke-opacity: 0.55;
        stroke-width: 2;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .halo {
        fill: var(--ts-accent);
        fill-opacity: 0.2;
      }
      .car {
        fill: var(--ts-accent);
        stroke: var(--ts-surface);
        stroke-width: 3;
      }
      .heading {
        fill: var(--ts-accent);
      }
      .scale path {
        fill: none;
        stroke: var(--ts-text);
        stroke-width: 1.5;
      }
      .scale text {
        fill: var(--ts-text);
        font-size: 0.75rem;
        dominant-baseline: middle;
      }
      .pulse {
        fill: var(--ts-accent);
        fill-opacity: 0.15;
        transform-origin: center;
        transform-box: fill-box;
        animation: pulse 2s ease-out infinite;
      }
      @keyframes pulse {
        from {
          transform: scale(0.6);
          opacity: 1;
        }
        to {
          transform: scale(1.4);
          opacity: 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .pulse {
          animation: none;
        }
      }
    `,
  ];

  static override properties = { model: { attribute: false }, place: {} };

  declare model: MiniMapModel | null;
  /** Name of the place, read out with the map. */
  declare place: string;

  constructor() {
    super();
    this.model = null;
    this.place = "";
  }

  override render() {
    const model = this.model;
    if (model === null) return nothing;
    const width = model.width || 360;
    const height = model.height || 220;
    const cx = width / 2;
    const cy = height / 2;
    const heading = model.heading;
    return svg`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid slice" role="img" aria-label=${model.empty ? t("map.unknown") : t("map.at", this.place || t("rows.unknownPlace"))}>
      <rect class="bg" width=${width} height=${height}></rect>
      ${model.empty ? nothing : model.roads.map((road) => svg`<path class="road" d=${road}></path>`)}
      ${model.moving ? svg`<circle class="pulse" cx=${cx} cy=${cy} r="26"></circle>` : nothing}
      ${model.empty
        ? nothing
        : svg`<circle class="halo" cx=${cx} cy=${cy} r="15"></circle>
          ${typeof heading === "number" && Number.isFinite(heading)
            ? svg`<path class="heading" d=${`M${String(cx)} ${(cy - 22).toFixed(1)} l7 13 l-7 -4 l-7 4 z`}
                transform=${`rotate(${String(Math.round(heading))} ${String(cx)} ${String(cy)})`}></path>`
            : nothing}
          <circle class="car" cx=${cx} cy=${cy} r="7"></circle>
          ${model.scale_m > 0
            ? svg`<g class="scale" transform=${`translate(16 ${String(Math.round(height - 16))})`}>
                <path d=${`M0 -4 V0 H${model.scale_width.toFixed(1)} V-4`}></path>
                <text x=${(model.scale_width + 6).toFixed(1)} y="-2">${scaleLabel(model.scale_m)}</text></g>`
            : nothing}`}
    </svg>`;
  }
}

customElements.define("ts-mini-map", TsMiniMap);

declare global {
  interface HTMLElementTagNameMap {
    "ts-mini-map": TsMiniMap;
  }
}
