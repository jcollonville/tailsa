import { afterEach, describe, expect, it } from "vitest";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";

async function drivingCard(speed: number) {
  const el = document.createElement("screen-overview");
  Object.assign(el, {
    api: fakeApi({
      summary: (id: number) =>
        Promise.resolve({ ...summary(id), status: "driving", live: { ...summary(id).live, speed_kmh: speed } }),
    }),
    vehicle: 1,
  });
  document.body.append(el);
  await settle(el);
  return el;
}

const line = (el: Element) =>
  (el.shadowRoot?.querySelector(".status .driving-line")?.textContent ?? "").replace(/\s+/g, " ").trim();

afterEach(() => {
  document.body.replaceChildren();
});

describe("speed under « En route » follows the live feed", () => {
  it("shows a pushed speed at once", async () => {
    const el = await drivingCard(50);
    expect(line(el)).toMatch(/^50\skm\/h/);
    el.applyLive({ speed_kmh: 63 });
    await settle(el);
    expect(line(el)).toMatch(/^63\skm\/h/);
  });

  it("shows 0 km/h when the server pushes 0 (car in Park)", async () => {
    const el = await drivingCard(50);
    el.applyLive({ speed_kmh: 0 });
    await settle(el);
    expect(line(el)).toMatch(/^0\skm\/h/);
  });
});
