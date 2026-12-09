import { LitElement, css, html, nothing, svg } from "lit";

/**
 * The car's position marker, shared by the overview and the location page: a translucent halo, the
 * blue dot, and on top of both a white navigation arrow (Google Maps style) turned to the heading.
 * The host is a zero-size box on the position; everything is centred on it, and the arrow turns
 * about it. Heading: degrees, 0 = north, clockwise (Tesla `GpsHeading`).
 */
export class TsHeadingPuck extends LitElement {
  static override properties = { heading: { attribute: false } };
  declare heading: number | null;

  constructor() {
    super();
    this.heading = null;
  }

  static override styles = css`
    :host {
      position: absolute;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      display: block;
      pointer-events: none;
    }
    .halo,
    .dot {
      position: absolute;
      border-radius: 50%;
      transform: translate(-50%, -50%);
    }
    .halo {
      width: 44px;
      height: 44px;
      background: var(--ts-accent);
      opacity: 0.22;
    }
    .dot {
      width: 28px;
      height: 28px;
      box-sizing: border-box;
      background: var(--ts-accent);
      border: 3px solid #fff;
      box-shadow: 0 1px 4px rgb(0 0 0 / 0.4);
    }
    /* Centred on the dot; the glyph points up, so rotate() is the compass heading. */
    .arrow {
      position: absolute;
      left: -13px;
      top: -13px;
      width: 26px;
      height: 26px;
      overflow: visible;
    }
    .arrow path {
      fill: #fff;
      stroke: rgb(0 0 0 / 0.25);
      stroke-width: 0.6;
      stroke-linejoin: round;
    }
  `;

  override render() {
    const heading = this.heading;
    const known = typeof heading === "number" && Number.isFinite(heading);
    return html`<span class="halo"></span>
      <span class="dot"></span>
      ${known
        ? svg`<svg class="arrow" viewBox="0 0 24 24" aria-hidden="true">
            <g transform=${`rotate(${String(((Math.round(heading) % 360) + 360) % 360)} 12 12)`}>
              <path d="M12 3.2 18.6 19.2 12 15.6 5.4 19.2Z"></path>
            </g>
          </svg>`
        : nothing}`;
  }
}

customElements.define("ts-heading-puck", TsHeadingPuck);

declare global {
  interface HTMLElementTagNameMap {
    "ts-heading-puck": TsHeadingPuck;
  }
}
