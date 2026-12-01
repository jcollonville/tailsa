import { afterEach, describe, expect, it } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import { sameLine, type LngLat, type TsRouteMap } from "./ts-route-map.js";

type Data = { features?: { geometry: { coordinates: LngLat } }[] };

/**
 * Stand-in for a MapLibre map (no WebGL here). Like MapLibre, `isStyleLoaded()` is false while a
 * GeoJSON source added or updated since the last render is still being processed.
 */
class FakeMap {
  sources = new Map<string, { data: unknown; setData(data: unknown): void }>();
  layers = new Set<string>();
  handlers = new Map<string, (() => void)[]>();
  fits = 0;
  pending = false;

  emit(event: string) {
    this.pending = false;
    for (const handler of this.handlers.get(event) ?? []) handler();
  }
  on(event: string, handler: () => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  once(event: string, handler: () => void) {
    this.on(event, handler);
  }
  isStyleLoaded() {
    return !this.pending;
  }
  getSource(id: string) {
    return this.sources.get(id);
  }
  addSource(id: string, spec: { data: unknown }) {
    const source = {
      data: spec.data,
      setData: (data: unknown) => {
        source.data = data;
        this.pending = true;
      },
    };
    this.sources.set(id, source);
    this.pending = true;
  }
  removeSource(id: string) {
    this.sources.delete(id);
  }
  getLayer(id: string) {
    return this.layers.has(id) ? { id } : undefined;
  }
  addLayer(spec: { id: string }) {
    this.layers.add(spec.id);
  }
  removeLayer(id: string) {
    this.layers.delete(id);
  }
  fitBounds() {
    this.fits += 1;
  }
  jumpTo() {
    this.fits += 1;
  }
  setStyle() {
    this.pending = true;
  }
  resize() {}
  remove() {}
}

const line: LngLat[] = [
  [0, 0],
  [0.01, 0.005],
  [0.02, 0.01],
];

async function mount(): Promise<{ el: TsRouteMap; map: FakeMap }> {
  const map = new FakeMap();
  const el = document.createElement("ts-route-map");
  el.createMap = () => Promise.resolve(map as unknown as MapLibreMap);
  el.route = line;
  el.cursor = line[0] ?? null;
  document.body.append(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  map.emit("load");
  return { el, map };
}

const cursorAt = (map: FakeMap) => (map.sources.get("cursor")?.data as Data | undefined)?.features?.[0]?.geometry.coordinates;

afterEach(() => {
  document.body.replaceChildren();
});

describe("<ts-route-map> cursor", () => {
  it("shows the cursor point as soon as the map has loaded", async () => {
    const { map } = await mount();
    expect(map.layers.has("cursor")).toBe(true);
    expect(cursorAt(map)).toEqual([0, 0]);
  });

  it("follows the cursor when it moves twice in a row, before the map has caught up", async () => {
    const { el, map } = await mount();
    el.cursor = [0.01, 0.005];
    await el.updateComplete;
    expect(cursorAt(map)).toEqual([0.01, 0.005]);
    el.cursor = [0.02, 0.01];
    await el.updateComplete;
    expect(cursorAt(map)).toEqual([0.02, 0.01]);
  });

  it("does not re-fit the map when the page passes the same route again in a new array", async () => {
    const { el, map } = await mount();
    const fits = map.fits;
    el.route = line.map(([lng, lat]) => [lng, lat]);
    el.cursor = [0.01, 0.005];
    await el.updateComplete;
    expect(map.fits).toBe(fits);
    expect(cursorAt(map)).toEqual([0.01, 0.005]);
  });

  it("repaints the route and the cursor after a theme change", async () => {
    const { el, map } = await mount();
    el.cursor = [0.02, 0.01];
    await el.updateComplete;
    // What a light/dark switch does: new style, then "style.load".
    (el as unknown as { onTheme(): void }).onTheme();
    map.sources.clear();
    map.layers.clear();
    map.emit("style.load");
    expect(map.layers.has("route-line")).toBe(true);
    expect(cursorAt(map)).toEqual([0.02, 0.01]);
  });
});

describe("sameLine", () => {
  it("compares routes point by point", () => {
    expect(sameLine(line, line.map(([lng, lat]) => [lng, lat]))).toBe(true);
    expect(sameLine(line, line.slice(0, 2))).toBe(false);
    expect(sameLine(line, [[0, 0], [0.01, 0.005], [0.02, 0.011]])).toBe(false);
    expect(sameLine(line, undefined)).toBe(false);
  });
});
