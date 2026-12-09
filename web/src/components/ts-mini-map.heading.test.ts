import { afterEach, describe, expect, it } from "vitest";
import "./ts-mini-map.js";

afterEach(() => {
  document.body.replaceChildren();
});

describe("heading arrow of the drawn mini-map", () => {
  it("starts on the edge of the car dot and turns about its centre", async () => {
    const el = document.createElement("ts-mini-map");
    el.model = { empty: false, roads: [], moving: false, width: 360, height: 220, scale_m: 200, scale_width: 60, heading: 90 };
    document.body.append(el);
    await el.updateComplete;
    const root = el.shadowRoot;
    const arrow = root?.querySelector("path.heading");
    const dot = root?.querySelector("circle.car");
    const cx = 180;
    const cy = 110;
    expect(arrow?.getAttribute("transform")).toBe(`rotate(90 ${cx} ${cy})`);
    const d = arrow?.getAttribute("d") ?? "";
    const tip = /^M([\d.]+) ([\d.]+)/.exec(d);
    if (tip === null) throw new Error("no tip");
    expect(Number(tip[1])).toBe(cx);
    const radius = Number(dot?.getAttribute("r"));
    const length = cy - Number(tip[2]);
    // Above the dot's edge, no more than 9 units beyond it.
    expect(length).toBeGreaterThan(radius);
    expect(length - radius).toBeLessThanOrEqual(9);
  });
});
