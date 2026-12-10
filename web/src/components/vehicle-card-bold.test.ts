import { afterEach, describe, expect, it } from "vitest";
import type { Summary } from "../api/client.js";
import { settle, summary } from "../test/fixtures.js";
import "./ts-vehicle-card.js";

async function mountCard(status: Summary["status"]) {
  const el = document.createElement("ts-vehicle-card");
  Object.assign(el, { summary: { ...summary(1), status, live: { ...summary(1).live, speed_kmh: 72 } } });
  document.body.append(el);
  await settle(el);
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("vehicle card: « Roule à … » is bold while driving", () => {
  it("bolds the driving note", async () => {
    const el = await mountCard("driving");
    const value = el.shadowRoot?.querySelector(".note strong.driving-value");
    expect(value?.textContent.replace(/\s+/g, " ").trim()).toMatch(/^Roule à 72\skm\/h$/);
  });

  it("leaves the charging note as it was", async () => {
    const el = await mountCard("charging");
    expect(el.shadowRoot?.querySelector(".driving-value")).toBeNull();
  });
});
