import { afterEach, describe, expect, it } from "vitest";
import type { Summary } from "../api/client.js";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";

async function mountOverview(status: Summary["status"]) {
  const el = document.createElement("screen-overview");
  Object.assign(el, {
    api: fakeApi({
      summary: (id: number) =>
        Promise.resolve({ ...summary(id), status, live: { ...summary(id).live, speed_kmh: 72 } }),
    }),
    vehicle: 1,
  });
  document.body.append(el);
  await settle(el);
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("overview: speed and place under « En route » are bold while driving", () => {
  it("wraps the speed and the place in bold elements", async () => {
    const el = await mountOverview("driving");
    const values = [...(el.shadowRoot?.querySelectorAll(".driving-line .driving-value") ?? [])];
    expect(values.map((v) => v.textContent.replace(/\s+/g, " ").trim())).toEqual([
      expect.stringMatching(/^72\skm\/h$/),
      "Maison",
    ]);
    for (const value of values) expect(value.tagName).toBe("STRONG");
  });

  it("keeps the planned-charge line under « Branchée » as it was", async () => {
    const el = await mountOverview("plugged");
    expect(el.shadowRoot?.querySelector(".driving-value")).toBeNull();
  });
});
