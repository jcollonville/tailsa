import { describe, expect, it } from "vitest";
import "./ts-overview-map.js";

type Listener = () => void;

/** A map that records its listeners; tiles are "rendered" with one named road under the car. */
function fakeMap(features: unknown[]) {
  const listeners = new Map<string, Listener[]>();
  const map = {
    on(name: string, fn: Listener) {
      listeners.set(name, [...(listeners.get(name) ?? []), fn]);
    },
    fire(name: string) {
      for (const fn of listeners.get(name) ?? []) fn();
    },
    jumpTo() {},
    setPadding() {},
    setStyle() {},
    resize() {},
    remove() {},
    project: () => ({ x: 50, y: 50 }),
    queryRenderedFeatures: () => features,
  };
  return map;
}

async function mount(features: unknown[]) {
  const el = document.createElement("ts-overview-map");
  const map = fakeMap(features);
  el.createMap = () => Promise.resolve(map as never);
  el.point = [0, 0];
  const roads: (string | null)[] = [];
  el.addEventListener("ts-road", (event) => roads.push(event instanceof CustomEvent ? (event.detail as string | null) : null));
  document.body.append(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { map, roads };
}

describe("overview map: the road under the car is reported to the screen", () => {
  it("emits ts-road with the road label when the tiles are idle", async () => {
    const { map, roads } = await mount([
      { sourceLayer: "transportation", properties: { class: "primary", ref: "D 935" } },
    ]);
    map.fire("load");
    map.fire("idle");
    expect(roads).toEqual(["D 935"]);
    document.body.replaceChildren();
  });

  it("emits null when no named road is under the car, and does not repeat the same label", async () => {
    const { map, roads } = await mount([]);
    map.fire("load");
    map.fire("idle");
    map.fire("idle");
    expect(roads).toEqual([null]);
    document.body.replaceChildren();
  });
});
