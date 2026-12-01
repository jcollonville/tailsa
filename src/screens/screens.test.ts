import { afterEach, describe, expect, it } from "vitest";
import { AuthRequiredError } from "../api/client.js";
import { a11yProblems, fakeApi, settle } from "../test/fixtures.js";
import "./screen-charge.js";
import "./screen-drive.js";
import "./screen-fleet.js";
import "./screen-list.js";
import "./screen-overview.js";
import "./screen-stats.js";
import { bucketLabel, statsCharts } from "./stats-model.js";
import { listRoute } from "../app/routes.js";

async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) {
  const el = document.createElement(tag);
  Object.assign(el, props);
  document.body.append(el);
  await settle(el as unknown as Element & { updateComplete: Promise<boolean> });
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("overview", () => {
  it("shows the car, its last drive and the month totals", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    expect(root.querySelector("ts-vehicle-card")).not.toBeNull();
    const cards = root.querySelectorAll("ts-recent-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]?.getAttribute("href")).toBe("/app/v/1/drives/41");
    expect(root.querySelector("ts-summary-strip")).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("reports a missing session to the shell", async () => {
    const events: string[] = [];
    document.addEventListener("ts-auth-required", () => events.push("auth"));
    await mount("screen-overview", { api: fakeApi({ summary: () => Promise.reject(new AuthRequiredError()) }), vehicle: 1 });
    expect(events).toEqual(["auth"]);
  });
});

describe("fleet", () => {
  it("shows one card per car, linked to its overview", async () => {
    const api = fakeApi();
    const { root } = await mount("screen-fleet", { api, vehicles: await api.vehicles() });
    const cards = [...root.querySelectorAll("ts-vehicle-card")];
    expect(cards.map((card) => card.getAttribute("href"))).toEqual(["/app/v/1", "/app/v/2"]);
  });
});

describe("drive and charge lists", () => {
  it("groups drives by day with a labelled date filter and a CSV link", async () => {
    const { root } = await mount("screen-list", {
      api: fakeApi(),
      route: listRoute("drives", 1, { from: "2026-11-01" }),
    });
    expect(root.querySelectorAll("section.day")).toHaveLength(1);
    expect(root.querySelector("ts-drive-row")?.getAttribute("href")).toBe("/app/v/1/drives/41");
    expect(root.querySelector<HTMLInputElement>("#from")?.value).toBe("2026-11-01");
    expect(root.querySelector("a[download]")?.getAttribute("href")).toMatch(/^\/v\/1\/drives\.csv\?from=/);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("navigates when the filter is applied", async () => {
    const { el, root } = await mount("screen-list", {
      api: fakeApi(),
      route: listRoute("charges", 1),
    });
    const targets: string[] = [];
    el.addEventListener("ts-navigate", (event) => targets.push(String((event as CustomEvent).detail)));
    const from = root.querySelector<HTMLInputElement>("#from");
    if (from) from.value = "2026-10-01";
    root.querySelector("form")?.requestSubmit();
    expect(targets).toEqual(["/app/v/1/charges?from=2026-10-01"]);
  });
});

describe("details", () => {
  it("shows a drive with figures, a map and accessible charts", async () => {
    const { root } = await mount("screen-drive", { api: fakeApi(), vehicle: 1, drive: 41 });
    expect(root.querySelector("h1")?.textContent).toContain("Trajet du");
    expect(root.querySelector("ts-route-map")).not.toBeNull();
    expect(root.querySelectorAll("ts-chart")).toHaveLength(4);
    expect(root.querySelector<HTMLInputElement>("input#cursor[type=range]")).not.toBeNull();
    expect(root.querySelector("form#edit-form")).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("shows a charge with its curves", async () => {
    const { root } = await mount("screen-charge", { api: fakeApi(), vehicle: 1, charge: 7 });
    expect(root.querySelector("h1")?.textContent).toContain("Charge du");
    expect(root.querySelectorAll("ts-chart")).toHaveLength(3);
  });

  it("explains a missing drive", async () => {
    const { ApiError } = await import("../api/client.js");
    const { root } = await mount("screen-drive", {
      api: fakeApi({ drive: () => Promise.reject(new ApiError(404, "not found")) }),
      vehicle: 1,
      drive: 999,
    });
    expect(root.querySelector("[role=alert]")?.textContent).toContain("n'existe pas");
  });
});

describe("stats", () => {
  it("draws the seven charts and the detailed table", async () => {
    const { root } = await mount("screen-stats", {
      api: fakeApi(),
      route: { name: "stats", vehicle: 1, period: "month", count: 12 },
    });
    expect(root.querySelectorAll("ts-chart")).toHaveLength(7);
    expect(root.querySelectorAll("section[aria-labelledby=detail] tbody tr")).toHaveLength(2);
    expect(root.querySelector("ts-tabs")).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("labels buckets in the local calendar", () => {
    expect(bucketLabel("2026-10-31T23:00:00Z", "month", "Europe/Paris")).toBe("nov. 2026");
    expect(bucketLabel("2026-10-31T23:00:00Z", "year", "Europe/Paris")).toBe("2026");
    expect(bucketLabel("2026-11-01T23:00:00Z", "week", "Europe/Paris")).toBe("2 nov.");
  });

  it("splits charged energy into AC and DC series", () => {
    const charts = statsCharts([], [], "month", "UTC");
    expect(charts.map((chart) => chart.series.length)).toEqual([1, 1, 2, 1, 1, 1, 1]);
  });
});
