import { afterEach, describe, expect, it } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import { absolutizeStyleUrls, basemapStyleUrl, type TsOverviewMap } from "./ts-overview-map.js";
import "./ts-overview-map.js";

class FakeMap {
  handlers = new Map<string, ((event?: unknown) => void)[]>();
  padding: unknown = null;
  center: unknown = null;
  styles: string[] = [];
  emit(event: string, payload?: unknown) {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }
  on(event: string, handler: (event?: unknown) => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  once(event: string, handler: (event?: unknown) => void) {
    this.on(event, handler);
  }
  jumpTo(options: { center?: unknown }) {
    this.center = options.center;
  }
  setPadding(padding: unknown) {
    this.padding = padding;
  }
  setStyle(style: string) {
    this.styles.push(style);
  }
  project() {
    return { x: 40, y: 50 };
  }
  features: unknown[] = [];
  queried: unknown = null;
  queryRenderedFeatures(box: unknown) {
    this.queried = box;
    return this.features;
  }
  resize() {}
  remove() {}
}

async function mount(car: { left: number; top: number } | null, loaded = true): Promise<{ el: TsOverviewMap; map: FakeMap }> {
  const map = new FakeMap();
  const el = document.createElement("ts-overview-map");
  el.createMap = () => Promise.resolve(map as unknown as MapLibreMap);
  el.point = [2.2945, 48.8584];
  el.car = car;
  el.style.width = "320px";
  el.style.height = "140px";
  // happy-dom has no layout: give the element a size.
  Object.defineProperty(el, "clientWidth", { value: 320 });
  Object.defineProperty(el, "clientHeight", { value: 140 });
  document.body.append(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (loaded) map.emit("load");
  return { el, map };
}

afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset["theme"];
});

describe("<ts-overview-map>", () => {
  it("uses the trips' basemap styles from the logger's tile proxy", () => {
    expect(basemapStyleUrl(false)).toMatch(/\/tiles\/p\/styles\/positron$/);
    expect(basemapStyleUrl(true)).toMatch(/\/tiles\/p\/styles\/dark$/);
  });

  it("shifts the map so the position marker is in the left strip, out of the car image", async () => {
    const { map } = await mount({ left: 80, top: 10 });
    // Left strip 80 px: marker at x = 40; right padding = 320 − 2 × 40 = 240.
    expect(map.padding).toMatchObject({ left: 0, right: 240, top: 0 });
    expect((map.padding as { bottom: number }).bottom).toBeGreaterThan(0);
  });

  it("places the HTML marker where MapLibre projects the car", async () => {
    const { el } = await mount({ left: 80, top: 10 });
    const marker = el.shadowRoot?.querySelector<HTMLElement>(".marker");
    expect(marker?.classList.contains("shown")).toBe(true);
    expect(marker?.style.transform).toBe("translate(40.0px, 50.0px)");
  });

  it("names the road under the position with the label the tiles carry, once the map is idle", async () => {
    const { el, map } = await mount({ left: 80, top: 10 });
    const chip = () => el.shadowRoot?.querySelector<HTMLElement>(".road");
    expect(chip()).toBeNull();
    map.features = [{ sourceLayer: "transportation", properties: { class: "primary", ref: "D 999", name: "Route Fictive" } }];
    map.emit("idle");
    await el.updateComplete;
    expect(chip()?.textContent.trim()).toBe("D 999");
    // The chip is looked up in a box around the marker (40, 50).
    expect(map.queried).toEqual([
      [20, 30],
      [60, 70],
    ]);
  });

  it("shows no chip when no named road is under the position", async () => {
    const { el, map } = await mount({ left: 80, top: 10 });
    map.features = [{ sourceLayer: "landuse", properties: { class: "park", name: "Parc" } }];
    map.emit("idle");
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".road")).toBeNull();
  });

  it("reports a failure when the style cannot load, so the overview falls back to the drawn mini-map", async () => {
    const { el, map } = await mount(null, false);
    let failed = 0;
    el.addEventListener("ts-map-failed", () => {
      failed += 1;
    });
    map.emit("error", { error: new Error("style") });
    expect(failed).toBe(1);
  });
});

describe("absolutizeStyleUrls", () => {
  it("makes root-relative sprite and glyphs absolute on this origin, keeping the glyph tokens", () => {
    const style = absolutizeStyleUrls(
      { sprite: "/tiles/p/sprites/ofm/ofm", glyphs: "/tiles/p/fonts/{fontstack}/{range}.pbf" },
      "https://logger.example",
    );
    expect(style.sprite).toBe("https://logger.example/tiles/p/sprites/ofm/ofm");
    expect(style.glyphs).toBe("https://logger.example/tiles/p/fonts/{fontstack}/{range}.pbf");
  });
});
