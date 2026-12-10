import { afterEach, describe, expect, it } from "vitest";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";

async function mountDriving(knownPlace: boolean) {
  const el = document.createElement("screen-overview");
  Object.assign(el, {
    api: fakeApi({
      summary: (id: number) =>
        Promise.resolve({ ...summary(id), status: "driving", place: knownPlace ? (summary(id).place ?? null) : null, live: { ...summary(id).live, speed_kmh: 72 } }),
    }),
    vehicle: 1,
  });
  document.body.append(el);
  await settle(el);
  return el;
}

const line = (el: Element) =>
  (el.shadowRoot?.querySelector(".status .driving-line")?.textContent ?? "").replace(/\s+/g, " ").trim();

const road = (el: Element, name: string | null) =>
  el.dispatchEvent(new CustomEvent("ts-road", { detail: name, bubbles: true, composed: true }));

afterEach(() => {
  document.body.replaceChildren();
});

describe("place under « En route »: geofence or cached address first, then the road read on the map", () => {
  it("uses the road label when the summary has no place", async () => {
    const el = await mountDriving(false);
    expect(line(el)).toMatch(/^72\skm\/h$/);
    road(el, "D 935");
    await settle(el);
    expect(line(el)).toMatch(/^72\skm\/h · D 935$/);
  });

  it("keeps the known place over the road label", async () => {
    const el = await mountDriving(true);
    road(el, "D 935");
    await settle(el);
    expect(line(el)).toMatch(/^72\skm\/h · Maison$/);
    expect(line(el)).not.toContain("D 935");
  });

  it("shows the speed alone when neither is known, and drops a road that is no longer under the car", async () => {
    const el = await mountDriving(false);
    road(el, "D 935");
    await settle(el);
    road(el, null);
    await settle(el);
    expect(line(el)).toMatch(/^72\skm\/h$/);
  });
});
