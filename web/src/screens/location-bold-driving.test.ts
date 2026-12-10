import { afterEach, describe, expect, it } from "vitest";
import type { Summary } from "../api/client.js";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-location.js";

async function mountLocation(status: Summary["status"], speed: number | null) {
  const base = fakeApi();
  const el = document.createElement("screen-location");
  Object.assign(el, {
    api: fakeApi({
      summary: (id: number) => Promise.resolve({ ...summary(id), status }),
      location: async (id: number) => ({ ...(await base.location(id)), speed_kmh: speed }),
    }),
    vehicle: 1,
  });
  document.body.append(el);
  await settle(el);
  await settle(el);
  return el;
}

const bold = (el: Element) =>
  [...(el.shadowRoot?.querySelectorAll(".driving-value") ?? [])].map((v) =>
    v.textContent.replace(/\s+/g, " ").trim(),
  );

afterEach(() => {
  document.body.replaceChildren();
});

describe("location page: position while driving is bold", () => {
  it("shows the speed and bolds the speed, the place, the address and the position", async () => {
    const el = await mountLocation("driving", 72);
    expect(bold(el)).toEqual([
      "Maison",
      expect.stringMatching(/^72\skm\/h$/),
      "1 Rue de l'Exemple, Villetest",
      expect.stringMatching(/^\d+,\d{5}, \d+,\d{5}$/),
    ]);
  });

  it("leaves the page as it was when the car is parked, with no speed row", async () => {
    const el = await mountLocation("parked", 0);
    expect(bold(el)).toEqual([]);
    expect(el.shadowRoot?.querySelector(".speed-item")).toBeNull();
  });
});

describe("location page: a pushed activity switches the bold on and off", () => {
  it("follows the websocket", async () => {
    const el = await mountLocation("parked", 72);
    expect(bold(el)).toEqual([]);
    el.applyLive({ activity: "driving" });
    await settle(el);
    expect(bold(el)).toHaveLength(4);
    el.applyLive({ activity: "parked" });
    await settle(el);
    expect(bold(el)).toEqual([]);
  });
});
