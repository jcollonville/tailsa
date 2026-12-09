import { LitElement, css, html, nothing, unsafeCSS, type PropertyValues } from "lit";
import type { Map as MapLibreMap } from "maplibre-gl";
import mapCss from "maplibre-gl/dist/maplibre-gl.css?inline";
import { roadLabel } from "../lib/road-label.js";
import { markerPadding, markerTarget, type CarBox, type Padding } from "../lib/map-offset.js";
import { shared } from "../theme/shared.js";
import type { LngLat } from "./ts-route-map.js";

/**
 * Neighbourhood zoom: about 2 km top to bottom on a 130–170 px map, close to the 2.2 km of the
 * drawn mini-map it replaces.
 */
const ZOOM = 14;

/** The trips' basemap styles, served by the logger's tile proxy (`/tiles/p/…`). */
export function basemapStyleUrl(dark: boolean): string {
  return new URL(`/tiles/p/styles/${dark ? "dark" : "positron"}`, location.origin).href;
}

/** Dark, as the page shows it: the saved choice (`data-theme`) wins over the system. */
export function pageIsDark(): boolean {
  const chosen = typeof document === "undefined" ? undefined : document.documentElement.dataset["theme"];
  if (chosen === "dark" || chosen === "light") return chosen === "dark";
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

type MapOptions = { style: string };

/**
 * The logger's tile proxy rewrites the style's sprite and glyphs to root-relative paths
 * (`/tiles/p/…`); MapLibre 6 requires absolute sprite URLs. Make them absolute on this origin
 * (same origin: the CSP is unchanged).
 */
export function absolutizeStyleUrls<T extends { sprite?: unknown; glyphs?: unknown }>(style: T, origin: string): T {
  // Plain concatenation: `new URL()` would percent-encode the `{fontstack}`/`{range}` tokens of glyphs.
  const base = origin.replace(/\/+$/, "");
  const absolute = (value: unknown) => (typeof value === "string" && value.startsWith("/") ? `${base}${value}` : value);
  const next = { ...style };
  if (typeof next.sprite === "string") next.sprite = absolute(next.sprite);
  else if (Array.isArray(next.sprite)) {
    next.sprite = next.sprite.map((entry: unknown) =>
      typeof entry === "object" && entry !== null && "url" in entry ? { ...entry, url: absolute(entry.url) } : entry,
    );
  }
  if (typeof next.glyphs === "string") next.glyphs = absolute(next.glyphs);
  return next;
}

/** Same-origin MapLibre, loaded on demand; no controls, no gestures (the map sits inside a link). */
async function maplibreMap(container: HTMLElement, options: MapOptions): Promise<MapLibreMap> {
  const [maplibre, worker] = await Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl-worker.mjs?url")]);
  maplibre.setWorkerUrl(worker.default);
  return new maplibre.Map({
    container,
    style: options.style,
    transformStyle: (_previous, next) => absolutizeStyleUrls(next, location.origin),
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
  });
}

/**
 * Decorative basemap of the overview, with the look of the trips' map. Centred on the car, but
 * shifted so that the position marker stays in the part of the map the car image does not cover.
 * The marker is an HTML overlay placed where MapLibre projects the car.
 */
export class TsOverviewMap extends LitElement {
  static override styles = [
    shared,
    unsafeCSS(mapCss),
    css`
      :host {
        display: block;
        position: relative;
        overflow: hidden;
        pointer-events: none;
      }
      .map {
        position: absolute;
        inset: 0;
      }
      .marker {
        position: absolute;
        left: 0;
        top: 0;
        width: 0;
        height: 0;
        visibility: hidden;
      }
      .marker.shown {
        visibility: visible;
      }
      .marker span {
        position: absolute;
        border-radius: 50%;
        transform: translate(-50%, -50%);
      }
      .halo {
        width: 34px;
        height: 34px;
        background: var(--ts-accent);
        opacity: 0.22;
      }
      .dot {
        width: 16px;
        height: 16px;
        box-sizing: border-box;
        background: var(--ts-accent);
        border: 3px solid var(--ts-surface);
        box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--ts-text) 55%, transparent), 0 1px 4px rgb(0 0 0 / 0.35);
      }
      /* The label the basemap prints for the road under the car, as a chip below the dot. */
      .road {
        position: absolute;
        left: 0;
        top: 16px;
        transform: translateX(-50%);
        padding: 2px 8px;
        border-radius: var(--ts-radius-pill);
        background: var(--ts-surface);
        border: 1px solid var(--ts-hairline);
        box-shadow: var(--ts-shadow-1);
        color: var(--ts-text);
        font-size: var(--ts-text-xs);
        font-weight: 650;
        line-height: 1.35;
        white-space: nowrap;
      }
      /* A chevron whose base is on the dot's edge (8 px from the centre), turning about the
         dot's centre. The dot and its ring are drawn over the base, so the two join. */
      .marker .heading {
        position: absolute;
        left: -6px;
        top: -16px;
        width: 12px;
        height: 8px;
        background: var(--ts-accent);
        border-radius: 0;
        clip-path: polygon(50% 0, 100% 100%, 50% 70%, 0 100%);
        transform-origin: 6px 16px;
        filter: drop-shadow(0 0 1px var(--ts-surface)) drop-shadow(0 0 1px var(--ts-surface));
      }
    `,
  ];

  static override properties = {
    point: { attribute: false },
    heading: { attribute: false },
    car: { attribute: false },
    failed: { state: true },
    road: { state: true },
  };

  declare point: LngLat | null;
  declare heading: number | null;
  /** Where the car image starts over the map, or null without a car image. */
  declare car: CarBox | null;
  declare failed: boolean;
  /** Road label read from the tiles under the position, or null. */
  declare road: string | null;

  /** Builds the map; replaced in tests. */
  createMap: (container: HTMLElement, options: MapOptions) => Promise<MapLibreMap> = maplibreMap;

  private map: MapLibreMap | null = null;
  private loaded = false;
  private media: MediaQueryList | null = null;
  private themeObserver: MutationObserver | null = null;
  private resize: ResizeObserver | null = null;
  private dark = false;

  constructor() {
    super();
    this.point = null;
    this.heading = null;
    this.car = null;
    this.failed = false;
    this.road = null;
  }

  override render() {
    return html`<div class="map"></div>
      <div class="marker" aria-hidden="true">
        <span class="halo"></span>
        ${typeof this.heading === "number" && Number.isFinite(this.heading)
          ? html`<span class="heading" style=${`transform: rotate(${String(Math.round(this.heading))}deg)`}></span>`
          : nothing}
        <span class="dot"></span>
        ${this.road !== null ? html`<span class="road">${this.road}</span>` : nothing}
      </div>`;
  }

  override firstUpdated() {
    void this.start();
  }

  override updated(changed: PropertyValues<this>) {
    const map = this.map;
    if (map === null || !this.loaded) return;
    if (changed.has("point") && this.point !== null) map.jumpTo({ center: this.point, zoom: ZOOM });
    if (changed.has("point") || changed.has("car")) this.place();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.media?.removeEventListener("change", this.onTheme);
    this.themeObserver?.disconnect();
    this.resize?.disconnect();
    this.map?.remove();
    this.map = null;
  }

  private async start() {
    const container = this.renderRoot.querySelector<HTMLElement>(".map");
    if (container === null || this.point === null) return;
    this.dark = pageIsDark();
    try {
      const map = await this.createMap(container, { style: basemapStyleUrl(this.dark) });
      this.map = map;
      map.on("load", () => {
        this.loaded = true;
        this.place();
      });
      // Style, sprite or tiles unreachable (e.g. TILE_UPSTREAM=off): fall back to the drawn mini-map.
      map.on("error", (event) => {
        console.warn("tailsa: overview map error", event.error);
        if (!this.loaded) this.fail();
      });
      map.on("idle", () => {
        this.readRoad();
      });
      map.on("move", () => {
        this.placeMarker();
      });
      map.jumpTo({ center: this.point, zoom: ZOOM });
      this.media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
      this.media?.addEventListener("change", this.onTheme);
      this.themeObserver = new MutationObserver(this.onTheme);
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      this.resize = new ResizeObserver(() => {
        map.resize();
        this.place();
      });
      this.resize.observe(this);
    } catch (error) {
      console.warn("tailsa: overview map unavailable (create)", error);
      this.fail();
    }
  }

  private fail() {
    this.failed = true;
    this.dispatchEvent(new CustomEvent("ts-map-failed", { bubbles: true, composed: true }));
  }

  private readonly onTheme = () => {
    const map = this.map;
    const dark = pageIsDark();
    if (map === null || dark === this.dark) return;
    this.dark = dark;
    map.setStyle(basemapStyleUrl(dark));
  };

  /** Shifts the map so that the car's position lands on the target point, then places the marker. */
  private place() {
    const map = this.map;
    if (map === null) return;
    const size = { width: this.clientWidth, height: this.clientHeight };
    if (size.width === 0 || size.height === 0) return;
    const padding: Padding = markerPadding(size, markerTarget(size, this.car));
    map.setPadding(padding);
    this.placeMarker();
  }

  /** Reads the label of the road under the marker from the rendered tiles. */
  private readRoad() {
    const map = this.map;
    if (map === null || this.point === null || !this.loaded) return;
    const at = map.project(this.point);
    const reach = 20;
    const features = map.queryRenderedFeatures([
      [at.x - reach, at.y - reach],
      [at.x + reach, at.y + reach],
    ]);
    this.road = roadLabel(features.map((feature) => ({ sourceLayer: feature.sourceLayer, properties: feature.properties })));
  }

  private placeMarker() {
    const map = this.map;
    const marker = this.renderRoot.querySelector<HTMLElement>(".marker");
    if (map === null || marker === null || this.point === null) return;
    const at = map.project(this.point);
    marker.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
    marker.classList.toggle("shown", this.loaded);
  }
}

customElements.define("ts-overview-map", TsOverviewMap);

declare global {
  interface HTMLElementTagNameMap {
    "ts-overview-map": TsOverviewMap;
  }
}
