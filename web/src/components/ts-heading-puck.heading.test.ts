import { afterEach, describe, expect, it } from "vitest";
import "./ts-heading-puck.js";
import "./ts-overview-map.js";
import "./ts-route-map.js";
import "../screens/screen-location.js";
import { fakeApi, settle } from "../test/fixtures.js";

/**
 * The heading arrow is drawn on top of the position dot (a white navigation arrow over the blue
 * dot), turns clockwise from north about the dot's centre, and is the same on the overview and on
 * the location page.
 */
const follows = (before: Element, after: Element) =>
  (before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}) {
  const el = document.createElement(tag);
  Object.assign(el, props);
  document.body.append(el);
  await settle(el as unknown as Element & { updateComplete: Promise<boolean> });
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("<ts-heading-puck>", () => {
  it("draws halo, then dot, then the arrow, so the arrow is on top", async () => {
    const el = await mount("ts-heading-puck", { heading: 90 });
    const halo = el.shadowRoot?.querySelector(".halo");
    const dot = el.shadowRoot?.querySelector(".dot");
    const arrow = el.shadowRoot?.querySelector(".arrow");
    expect(halo && dot && arrow).toBeTruthy();
    expect(follows(halo as Element, dot as Element)).toBe(true);
    expect(follows(dot as Element, arrow as Element)).toBe(true);
  });

  it.each([0, 90, 225, 359])("turns the arrow by %i° clockwise", async (heading) => {
    const el = await mount("ts-heading-puck", { heading });
    expect(el.shadowRoot?.querySelector<HTMLElement>(".arrow")?.getAttribute("style")).toContain(`rotate(${heading}deg)`);
  });

  it("draws no arrow when the heading is unknown", async () => {
    const el = await mount("ts-heading-puck", { heading: null });
    expect(el.shadowRoot?.querySelector(".arrow")).toBeNull();
    expect(el.shadowRoot?.querySelector(".dot")).not.toBeNull();
  });

  it("points up at 0°: the arrow tip is the top of its path", async () => {
    const el = await mount("ts-heading-puck", { heading: 0 });
    const d = el.shadowRoot?.querySelector(".arrow path")?.getAttribute("d") ?? "";
    const points = [...d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
    const top = Math.min(...points.map(([, y]) => y));
    const tips = points.filter(([, y]) => y === top);
    expect(tips).toHaveLength(1);
    expect(tips[0]?.[0]).toBe(12); // centred in a 24-wide box
  });
});

describe("overview marker", () => {
  it("uses the shared puck with the heading", async () => {
    const el = await mount("ts-overview-map", { heading: 225 });
    const puck = el.shadowRoot?.querySelector("ts-heading-puck");
    expect(puck?.heading).toBe(225);
    expect(el.shadowRoot?.querySelector(".marker .heading")).toBeNull();
  });
});

describe("location page", () => {
  it("passes the car's heading to the large map", async () => {
    const el = await mount("screen-location", { api: fakeApi(), vehicle: 1 });
    const map = el.shadowRoot?.querySelector<HTMLElement & { heading?: number | null }>("ts-route-map");
    expect(map).not.toBeNull();
    expect(map?.heading).not.toBeUndefined();
  });
});

describe("large map", () => {
  it("draws the puck for the car's position instead of the plain end dot", async () => {
    const el = await mount("ts-route-map", { point: [2.3, 48.9], heading: 90 });
    (el as unknown as { failed: boolean }).failed = false;
    await settle(el);
    const puck = el.shadowRoot?.querySelector<HTMLElement & { heading: number | null }>("ts-heading-puck");
    expect(puck?.heading).toBe(90);
  });

  it("keeps the plain end dot when no heading is given (trips, charges)", async () => {
    const el = await mount("ts-route-map", { point: [2.3, 48.9] });
    expect(el.shadowRoot?.querySelector("ts-heading-puck")).toBeNull();
  });
});
