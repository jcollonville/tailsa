import { afterEach, describe, expect, it } from "vitest";
import type { TsOverviewMap } from "./ts-overview-map.js";
import "./ts-overview-map.js";

/**
 * The heading arrow of the overview marker: it turns clockwise from north (Tesla's GpsHeading is
 * 0 = north, 90 = east) about the centre of the position dot, and its base touches the dot.
 * happy-dom has no layout, so the geometry is read from the stylesheet.
 */
async function mount(heading: number | null): Promise<TsOverviewMap> {
  const el = document.createElement("ts-overview-map");
  el.heading = heading;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("heading arrow of the overview marker", () => {
  it("is the shared puck, carrying the heading", async () => {
    const el = await mount(90);
    const puck = el.shadowRoot?.querySelector<HTMLElement & { heading: number | null }>("ts-heading-puck");
    expect(puck?.heading).toBe(90);
  });
});
