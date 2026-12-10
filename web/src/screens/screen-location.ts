import { css, html, nothing, type PropertyValues } from "lit";
import type { Location } from "../api/client.js";
import "../components/ts-route-map.js";
import { icon } from "../components/icons.js";
import { updatedText } from "../lib/describe.js";
import { fmt, number } from "../lib/format.js";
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
      /* While driving: the speed, the place, the address and the position stand out. */
      .driving-value {
        font-weight: 700;
      }
      /* Speed 20 % larger while driving. */
      .speed-item .driving-value {
        font-size: 1.2em;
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
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    load: { state: true },
    driving: { state: true },
  };

  declare vehicle: number;
  declare load: Load<Location>;
  /** The car is driving, from the summary at first, then from the pushed `activity`. */
  declare driving: boolean;

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
    this.driving = false;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle") || changed.has("api")) void this.refresh();
  }

  protected override showPushed(pushed: Pushed): void {
    if (typeof pushed.activity === "string") this.driving = pushed.activity === "driving";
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
    const [read, status] = await Promise.all([
      this.fetch((api) => api.location(vehicle), `location:${String(vehicle)}`),
      this.api?.summary(vehicle).then(
        (summary) => summary.status,
        () => null,
      ) ?? Promise.resolve(null),
    ]);
    if (vehicle !== this.vehicle) return;
    if (status !== null && typeof this.pushedDuringRead.activity !== "string") this.driving = status === "driving";
    if (vehicle !== this.vehicle) return;
    const load = read.state === "ready" ? { ...read, data: patchLocation(read.data, this.pushedDuringRead) } : read;
    this.load = this.settle(this.load, load, quiet || seeded);
    if (!quiet && !seeded) this.announceTitle(t("location.title"));
  }

  /** The value itself when driving, so it shows bold; the plain value otherwise. */
  private value(text: string) {
    return this.driving ? html`<strong class="driving-value">${text}</strong>` : text;
  }

  override render() {
    const driving = this.driving;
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
                <h1>${this.value(where.place?.name ?? t("location.unknown"))}</h1>
                <p>${updatedText(where.updated_at ?? null)}</p>
              </div>
            </div>
            <dl class="group">
              ${driving && typeof where.speed_kmh === "number"
                ? html`<div class="item speed-item"><dt class="label">${t("location.speed")}</dt><dd class="value">${this.value(fmt.speed(where.speed_kmh))}</dd></div>`
                : nothing}
              ${where.address
                ? html`<div class="item"><dt class="label">${t("location.address")}</dt><dd class="value">${this.value(where.address)}</dd></div>`
                : nothing}
              <div class="item"><dt class="label">${t("location.coordinates")}</dt><dd class="value">${this.value(coordinates)}</dd></div>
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
