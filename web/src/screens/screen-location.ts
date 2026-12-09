import { css, html, nothing, type PropertyValues } from "lit";
import type { Location } from "../api/client.js";
import "../components/ts-route-map.js";
import { icon } from "../components/icons.js";
import { updatedText } from "../lib/describe.js";
import { number } from "../lib/format.js";
import { patchLocation, type Pushed } from "../lib/live-patch.js";
import { t } from "../i18n/i18n.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/** Where the car is: a detailed map, then the place and its full address. */
export class ScreenLocation extends Screen {
  static override styles = [
    ...Screen.styles,
    css`
      ts-route-map {
        --map-height: clamp(280px, 55vh, 560px);
        --map-radius: var(--ts-radius-lg);
      }
      .place {
        display: flex;
        gap: var(--ts-space-3);
        align-items: flex-start;
      }
      .place h1 {
        margin: 0;
        font-size: var(--ts-text-xl);
      }
      .place p {
        margin: 2px 0 0;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
      }
      .group .item .label {
        color: var(--ts-muted);
      }
      .group .item .value {
        color: var(--ts-text);
      }
      @media (min-width: 900px) {
        .layout {
          display: grid;
          grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
          gap: var(--ts-gap);
          align-items: start;
        }
      }
    `,
  ];
  static override properties = { ...Screen.properties, vehicle: { type: Number }, load: { state: true } };

  declare vehicle: number;
  declare load: Load<Location>;

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle") || changed.has("api")) void this.refresh();
  }

  protected override showPushed(pushed: Pushed): void {
    if (this.load.state !== "ready") return;
    const data = patchLocation(this.load.data, pushed);
    if (data !== this.load.data) this.load = { state: "ready", data };
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const vehicle = this.vehicle;
    if (!quiet) this.load = this.seed(`location:${String(vehicle)}`);
    const seeded = this.load.state === "ready";
    if (!quiet && seeded) this.announceTitle(t("location.title"));
    this.beginRead();
    const read = await this.fetch((api) => api.location(vehicle), `location:${String(vehicle)}`);
    if (vehicle !== this.vehicle) return;
    const load = read.state === "ready" ? { ...read, data: patchLocation(read.data, this.pushedDuringRead) } : read;
    this.load = this.settle(this.load, load, quiet || seeded);
    if (!quiet && !seeded) this.announceTitle(t("location.title"));
  }

  override render() {
    return this.show(this.load, t("location.title"), (where) => {
      const point: [number, number] = [where.longitude, where.latitude];
      const coordinates = `${number(where.latitude, 5)}, ${number(where.longitude, 5)}`;
      const osm = `https://www.openstreetmap.org/?mlat=${String(where.latitude)}&mlon=${String(where.longitude)}#map=17/${String(where.latitude)}/${String(where.longitude)}`;
      return html`<div class="stack">
        <div class="layout">
          <ts-route-map .point=${point} .heading=${where.heading_deg ?? null} label=${t("location.title")}></ts-route-map>
          <div class="stack">
            <div class="place">
              <span class="tile drive" aria-hidden="true">${icon("map-pin")}</span>
              <div>
                <h1>${where.place?.name ?? t("location.unknown")}</h1>
                <p>${updatedText(where.updated_at ?? null)}</p>
              </div>
            </div>
            <dl class="group">
              ${where.address
                ? html`<div class="item"><dt class="label">${t("location.address")}</dt><dd class="value">${where.address}</dd></div>`
                : nothing}
              <div class="item"><dt class="label">${t("location.coordinates")}</dt><dd class="value">${coordinates}</dd></div>
              ${typeof where.heading_deg === "number"
                ? html`<div class="item"><dt class="label">${t("location.heading")}</dt><dd class="value">${number(where.heading_deg, 0)}°</dd></div>`
                : nothing}
            </dl>
            <a class="button" href=${osm} target="_blank" rel="noopener noreferrer">${icon("map-pin")}${t("location.openMap")}</a>
          </div>
        </div>
      </div>`;
    });
  }
}

customElements.define("screen-location", ScreenLocation);

declare global {
  interface HTMLElementTagNameMap {
    "screen-location": ScreenLocation;
  }
}
