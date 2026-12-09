import "./ts-heading-puck.js";
import { LitElement, css, html, nothing, unsafeCSS, type PropertyValues } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import type { Map as MapLibreMap } from "maplibre-gl";
import mapCss from "maplibre-gl/dist/maplibre-gl.css?inline";
import { shared } from "../theme/shared.js";

/** [longitude, latitude] */
export type LngLat = [number, number];

function token(host: Element, name: string, fallback: string): string {
  const value = getComputedStyle(host).getPropertyValue(name).trim();
  return value || fallback;
}

/** The real MapLibre map, loaded on demand (tests pass a stand-in: no WebGL there). */
async function maplibreMap(container: HTMLElement, style: string): Promise<MapLibreMap> {
  const [maplibre, worker] = await Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl-worker.mjs?url")]);
  maplibre.setWorkerUrl(worker.default);
  const map = new maplibre.Map({
    container,
    style,
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
    maxZoom: 14,
    fadeDuration: 0,
    cooperativeGestures: true,
    locale: {
      "NavigationControl.ZoomIn": t("map.zoomIn"),
      "NavigationControl.ZoomOut": t("map.zoomOut"),
      "CooperativeGesturesHandler.WindowsHelpText": t("map.helpWindows"),
      "CooperativeGesturesHandler.MacHelpText": t("map.helpMac"),
      "CooperativeGesturesHandler.MobileHelpText": t("map.helpMobile"),
    },
  });
  map.addControl(new maplibre.NavigationControl({ showCompass: false, visualizePitch: false }), "top-right");
  map.touchZoomRotate.disableRotation();
  // MapLibre opens the compact credits on load; keep them folded behind the "i".
  map.once("load", () => {
    container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
  });
  map.on("error", (event) => {
    if (!map.loaded()) console.warn("tailsa: map error", event.error);
  });
  return map;
}

/** Same points in the same order. */
export function sameLine(a: readonly LngLat[] | undefined, b: readonly LngLat[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  return a.every((point, i) => {
    const other = b[i];
    return other !== undefined && point[0] === other[0] && point[1] === other[1];
  });
}

function darkScheme(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

/**
 * Interactive basemap of a drive or a charge location. Tiles and styles come from the server's
 * session-protected tile proxy. MapLibre loads on demand; its worker is a same-origin module
 * file (CSP worker-src 'self'). The map itself is decorative for screen readers: the page states
 * the start and end places in text.
 */
export class TsRouteMap extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    unsafeCSS(mapCss),
    css`
      :host {
        display: block;
      }
      .frame {
        position: relative;
        height: var(--map-height, clamp(240px, 42vh, 380px));
        border-radius: var(--map-radius, var(--ts-radius));
        overflow: hidden;
        background: var(--ts-surface-2);
      }
      .map {
        position: absolute;
        inset: 0;
      }
      ts-heading-puck.puck {
        visibility: hidden;
      }
      .fallback {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        margin: 0;
        padding: 16px;
        text-align: center;
      }
      .maplibregl-ctrl-group {
        border-radius: var(--ts-radius-sm);
        overflow: hidden;
        box-shadow: var(--ts-shadow-1);
      }
      .maplibregl-ctrl-group button {
        min-width: 40px;
        min-height: 40px;
      }
      /* Pinch to zoom on touch screens: no buttons over the map. */
      @media (pointer: coarse) {
        .maplibregl-ctrl-top-right {
          display: none;
        }
      }
      /* Attribution: a small translucent "i" that opens the credits on tap. */
      .maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib.maplibregl-compact {
        min-height: 22px;
        margin: 0 6px 6px 0;
        padding: 0;
        border-radius: 11px;
        background: color-mix(in srgb, var(--ts-surface) 70%, transparent);
        color: var(--ts-muted);
        font-size: 0.625rem;
        line-height: 22px;
      }
      .maplibregl-ctrl-attrib.maplibregl-compact .maplibregl-ctrl-attrib-button {
        width: 22px;
        height: 22px;
        min-width: 0;
        min-height: 0;
        opacity: 0.6;
        background-size: 16px;
      }
      .maplibregl-ctrl-attrib.maplibregl-compact-show {
        padding: 0 26px 0 8px;
      }
      .maplibregl-ctrl-attrib a {
        color: inherit;
      }
    `,
  ];

  static override properties = {
    // The drive screen builds a new array on each render (e.g. each cursor move): compare the
    // points, so that only a different route repaints everything and re-fits the map.
    route: { attribute: false, hasChanged: (value: LngLat[], old: LngLat[] | undefined) => !sameLine(value, old) },
    point: { attribute: false },
    heading: { attribute: false },
    cursor: { attribute: false },
    label: {},
    failed: { state: true },
  };

  declare route: LngLat[];
  declare point: LngLat | null;
  /** Compass heading of the car at `point`, drawn by the puck when given (location page). */
  declare heading: number | null | undefined;
  /** Position of the shared map/curves cursor. Moving it never re-fits the map. */
  declare cursor: LngLat | null;
  declare label: string;
  declare failed: boolean;

  /** Builds the map; replaced in tests. */
  createMap: (container: HTMLElement, style: string) => Promise<MapLibreMap> = maplibreMap;

  private map: MapLibreMap | null = null;
  /**
   * The style is loaded and the layers can be painted. Not `map.isStyleLoaded()`: MapLibre
   * returns false while a GeoJSON source is being (re)processed, i.e. right after each paint.
   */
  private ready = false;
  private media: MediaQueryList | null = null;

  constructor() {
    super();
    this.route = [];
    this.point = null;
    this.cursor = null;
    this.heading = undefined;
    this.label = t("map.label");
    this.failed = false;
  }

  override render() {
    const empty = this.route.length === 0 && this.point === null;
    return html`<div class="frame" role="region" aria-label=${this.label}>
      ${empty || this.failed
        ? html`<p class="fallback muted">${empty ? t("map.noPosition") : t("map.failed")}</p>`
        : html`<div class="map"></div>`}
      ${this.heading !== undefined && this.point !== null && !this.failed
        ? html`<ts-heading-puck class="puck" .heading=${this.heading}></ts-heading-puck>`
        : nothing}
    </div>`;
  }

  override firstUpdated() {
    void this.start();
  }

  override updated(changed: PropertyValues<this>) {
    // Before the style has loaded, the "load" handler paints the latest route and cursor.
    if (this.map === null || !this.ready) return;
    if (changed.has("route") || changed.has("point")) this.paint(this.map, true);
    else if (changed.has("cursor")) this.paintCursor(this.map);
  }

  /** Puts the HTML puck on the pixel MapLibre gives for the car's position. */
  private placePuck() {
    const map = this.map;
    const puck = this.renderRoot.querySelector<HTMLElement>("ts-heading-puck.puck");
    if (map === null || puck === null || this.point === null || !this.ready) return;
    const at = map.project(this.point);
    puck.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
    puck.style.visibility = "visible";
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.media?.removeEventListener("change", this.onTheme);
    this.map?.remove();
    this.map = null;
  }

  private async start() {
    const container = this.renderRoot.querySelector<HTMLElement>(".map");
    if (container === null) return;
    try {
      const map = await this.createMap(container, this.styleUrl());
      map.on("load", () => {
        this.ready = true;
        this.paint(map, true);
      });
      map.on("move", () => {
        this.placePuck();
      });
      this.map = map;
      this.media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
      this.media?.addEventListener("change", this.onTheme);
      new ResizeObserver(() => {
        map.resize();
      }).observe(container);
    } catch (error) {
      console.warn("tailsa: map unavailable", error);
      this.failed = true;
    }
  }

  private styleUrl(): string {
    return `/tiles/p/styles/${darkScheme() ? "dark" : "positron"}`;
  }

  private readonly onTheme = () => {
    const map = this.map;
    if (map === null) return;
    this.ready = false;
    map.setStyle(this.styleUrl());
    map.once("style.load", () => {
      this.ready = true;
      this.paint(map, false);
    });
  };

  /** The cursor is a square-ish ring with a thick dark border: distinct from the round ends. */
  private paintCursor(map: MapLibreMap) {
    if (!this.ready) return;
    const data = {
      type: "FeatureCollection" as const,
      features:
        this.cursor === null
          ? []
          : [{ type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates: this.cursor } }],
    };
    const source = map.getSource("cursor");
    if (source !== undefined && "setData" in source && typeof source.setData === "function") {
      (source as unknown as { setData(value: typeof data): void }).setData(data);
      return;
    }
    map.addSource("cursor", { type: "geojson", data });
    map.addLayer({
      id: "cursor",
      type: "circle",
      source: "cursor",
      paint: {
        "circle-radius": 9,
        "circle-color": token(this, "--ts-surface", "#ffffff"),
        "circle-stroke-width": 5,
        "circle-stroke-color": token(this, "--ts-text", "#16181d"),
      },
    });
  }

  private paint(map: MapLibreMap, fit: boolean) {
    for (const id of ["route-casing", "route-line", "ends", "cursor"]) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of ["route", "ends", "cursor"]) if (map.getSource(id)) map.removeSource(id);
    const accent = token(this, "--ts-accent", "#2f5fd0");
    const text = token(this, "--ts-text", "#16181d");
    const surface = token(this, "--ts-surface", "#ffffff");
    const line = this.route;
    if (line.length >= 2) {
      map.addSource("route", {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } },
      });
      map.addLayer({
        id: "route-casing",
        type: "line",
        source: "route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": surface, "line-width": 7, "line-opacity": 0.92 },
      });
      map.addLayer({
        id: "route-line",
        type: "line",
        source: "route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": accent, "line-width": 4 },
      });
    }
    const first = line[0];
    const last = line.at(-1);
    const ends =
      first !== undefined && last !== undefined
        ? [
            { kind: "start", at: first },
            { kind: "end", at: last },
          ]
        : this.point !== null && this.heading === undefined
          ? [{ kind: "end", at: this.point }]
          : [];
    map.addSource("ends", {
      type: "geojson",
      data: {
        type: "FeatureCollection",
        features: ends.map((end) => ({
          type: "Feature",
          properties: { kind: end.kind },
          geometry: { type: "Point", coordinates: end.at },
        })),
      },
    });
    // Start: hollow ring; end: filled dot. Shape tells them apart, not only colour.
    map.addLayer({
      id: "ends",
      type: "circle",
      source: "ends",
      paint: {
        "circle-radius": ["match", ["get", "kind"], "end", 8, 6.5],
        "circle-color": ["match", ["get", "kind"], "end", accent, surface],
        "circle-stroke-width": 3,
        "circle-stroke-color": ["match", ["get", "kind"], "end", surface, text],
      },
    });
    this.paintCursor(map);
    this.placePuck();
    if (!fit) return;
    if (line.length >= 2 && first !== undefined) {
      let west = first[0];
      let east = first[0];
      let south = first[1];
      let north = first[1];
      for (const [lng, lat] of line) {
        west = Math.min(west, lng);
        east = Math.max(east, lng);
        south = Math.min(south, lat);
        north = Math.max(north, lat);
      }
      map.fitBounds(
        [
          [west, south],
          [east, north],
        ],
        { padding: 48, maxZoom: 14, animate: false },
      );
    } else {
      const center = first ?? this.point;
      if (center !== null) map.jumpTo({ center, zoom: 14 });
    }
  }
}

customElements.define("ts-route-map", TsRouteMap);

declare global {
  interface HTMLElementTagNameMap {
    "ts-route-map": TsRouteMap;
  }
}

