import { LitElement, css, html, unsafeCSS, type PropertyValues } from "lit";
import type { Map as MapLibreMap } from "maplibre-gl";
import mapCss from "maplibre-gl/dist/maplibre-gl.css?inline";
import { shared } from "../theme/shared.js";

/** [longitude, latitude] */
export type LngLat = [number, number];

function token(host: Element, name: string, fallback: string): string {
  const value = getComputedStyle(host).getPropertyValue(name).trim();
  return value || fallback;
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
  static override styles = [
    shared,
    unsafeCSS(mapCss),
    css`
      :host {
        display: block;
      }
      .frame {
        position: relative;
        height: 320px;
        border-radius: 14px;
        overflow: hidden;
        background: var(--ts-surface-2);
      }
      .map {
        position: absolute;
        inset: 0;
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
      .maplibregl-ctrl button {
        min-width: 44px;
        min-height: 44px;
      }
    `,
  ];

  static override properties = {
    route: { attribute: false },
    point: { attribute: false },
    cursor: { attribute: false },
    label: {},
    failed: { state: true },
  };

  declare route: LngLat[];
  declare point: LngLat | null;
  /** Position of the shared map/curves cursor. Moving it never re-fits the map. */
  declare cursor: LngLat | null;
  declare label: string;
  declare failed: boolean;

  private map: MapLibreMap | null = null;
  private media: MediaQueryList | null = null;

  constructor() {
    super();
    this.route = [];
    this.point = null;
    this.cursor = null;
    this.label = "Carte";
    this.failed = false;
  }

  override render() {
    const empty = this.route.length === 0 && this.point === null;
    return html`<div class="frame" role="region" aria-label=${this.label}>
      ${empty || this.failed
        ? html`<p class="fallback muted">${empty ? "Pas de position enregistrée." : "La carte n'a pas pu se charger."}</p>`
        : html`<div class="map"></div>`}
    </div>`;
  }

  override firstUpdated() {
    void this.start();
  }

  override updated(changed: PropertyValues<this>) {
    // Before the style has loaded, the "load" handler paints the latest route.
    if (this.map === null || !this.map.isStyleLoaded()) return;
    if (changed.has("route") || changed.has("point")) this.paint(this.map, true);
    else if (changed.has("cursor")) this.paintCursor(this.map);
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
      const [maplibre, worker] = await Promise.all([
        import("maplibre-gl"),
        import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
      ]);
      maplibre.setWorkerUrl(worker.default);
      const map = new maplibre.Map({
        container,
        style: this.styleUrl(),
        attributionControl: { compact: true },
        dragRotate: false,
        pitchWithRotate: false,
        maxZoom: 14,
        fadeDuration: 0,
        cooperativeGestures: true,
        locale: {
          "NavigationControl.ZoomIn": "Zoom avant",
          "NavigationControl.ZoomOut": "Zoom arrière",
          "CooperativeGesturesHandler.WindowsHelpText": "Utilisez Ctrl + molette pour zoomer",
          "CooperativeGesturesHandler.MacHelpText": "Utilisez ⌘ + molette pour zoomer",
          "CooperativeGesturesHandler.MobileHelpText": "Utilisez deux doigts pour déplacer la carte",
        },
      });
      map.addControl(new maplibre.NavigationControl({ showCompass: false, visualizePitch: false }), "top-right");
      map.touchZoomRotate.disableRotation();
      map.on("load", () => {
        this.paint(map, true);
      });
      map.on("error", (event) => {
        if (!map.loaded()) console.warn("tailsa: map error", event.error);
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
    map.setStyle(this.styleUrl());
    map.once("style.load", () => {
      this.paint(map, false);
    });
  };

  /** The cursor is a square-ish ring with a thick dark border: distinct from the round ends. */
  private paintCursor(map: MapLibreMap) {
    if (!map.isStyleLoaded()) return;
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
        : this.point !== null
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

