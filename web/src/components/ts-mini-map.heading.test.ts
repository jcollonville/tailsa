import { afterEach, describe, expect, it } from "vitest";
import "./ts-mini-map.js";

afterEach(() => {
  document.body.replaceChildren();
});

describe("heading arrow of the drawn mini-map", () => {
  it("uses the shared puck, centred, with the heading", async () => {
    const el = document.createElement("ts-mini-map");
    el.model = { empty: false, roads: [], moving: false, width: 360, height: 220, scale_m: 200, scale_width: 60, heading: 90 };
    document.body.append(el);
    await el.updateComplete;
    const puck = el.shadowRoot?.querySelector<HTMLElement & { heading: number | null }>("ts-heading-puck");
    expect(puck?.heading).toBe(90);
    expect(el.shadowRoot?.querySelector("circle.car")).toBeNull();
  });
});
