import { afterEach, describe, expect, it } from "vitest";
import { a11yProblems, charge, drive, settle, summary } from "../test/fixtures.js";
import type { ChartData } from "./chart-model.js";
import "./ts-battery.js";
import "./ts-chart.js";
import "./ts-mini-map.js";
import "./ts-rows.js";
import "./ts-summary-strip.js";
import "./ts-tabs.js";
import "./ts-vehicle-card.js";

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

const twoSeries: ChartData = {
  kind: "line",
  title: "Tension et courant",
  x: [0, 1],
  xLabels: ["20:00", "23:00"],
  xTitle: "Heure",
  series: [
    { label: "Tension", unit: "V", decimals: 0, values: [230, 231] },
    { label: "Courant", unit: "A", decimals: 0, values: [16, 0] },
  ],
};

describe("<ts-chart>", () => {
  it("names the drawing, describes it and offers the data as a table", async () => {
    const { root } = await mount("ts-chart", { data: twoSeries });
    const drawing = root.querySelector("svg[role=img]");
    expect(drawing?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(root.querySelector(".summary")?.textContent).toContain("Tension : de 230");
    expect(root.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(root.querySelectorAll("thead th")).toHaveLength(3);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("tells series apart by dash pattern, not only colour", async () => {
    const { root } = await mount("ts-chart", { data: twoSeries });
    const dashes = [...root.querySelectorAll("path.line")].map((path) => path.getAttribute("stroke-dasharray") ?? "");
    expect(new Set(dashes).size).toBeGreaterThan(1);
    expect(root.querySelectorAll(".legend li")).toHaveLength(2);
  });
});

describe("<ts-battery>", () => {
  it("announces level, limit and charging in text", async () => {
    const { root } = await mount("ts-battery", { level: 72, limit: 80, charging: true });
    expect(root.querySelector("svg")?.getAttribute("aria-label")).toBe("Batterie 72 %, limite de charge 80 %, en charge");
  });
});

describe("<ts-tabs>", () => {
  it("marks only the current link", async () => {
    const { root } = await mount("ts-tabs", {
      label: "Sections",
      items: [
        { label: "Trajets", href: "/app/v/1/drives", current: true },
        { label: "Charges", href: "/app/v/1/charges", current: false },
      ],
    });
    const links = [...root.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("aria-current"))).toEqual(["page", null]);
    expect(root.querySelector("nav")?.getAttribute("aria-label")).toBe("Sections");
  });
});

describe("rows and cards", () => {
  it("renders a drive as one link with places and figures", async () => {
    const { root } = await mount("ts-drive-row", { drive, href: "/app/v/1/drives/41", timeZone: "UTC" });
    const link = root.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/app/v/1/drives/41");
    expect(link?.textContent).toContain("Maison");
    expect(link?.textContent).toContain("Avenue Fictive");
    expect(link?.textContent).toContain("23,4");
    expect(root.querySelectorAll("a")).toHaveLength(1);
  });

  it("renders a charge with energy added, power and cost", async () => {
    const { root } = await mount("ts-charge-row", { charge, href: "/app/v/1/charges/7", timeZone: "UTC" });
    const text = root.querySelector("a")?.textContent ?? "";
    expect(text).toContain("+30,0");
    expect(text).toContain("11");
    expect(text).toContain("6,30");
  });

  it("shows the vehicle card with status text and facts", async () => {
    const { root } = await mount("ts-vehicle-card", { summary: summary(1) });
    expect(root.querySelector("h2")?.textContent).toContain("Voiture A");
    expect(root.querySelector(".chip")?.textContent).toContain("Garée");
    expect(root.querySelector("dl")?.textContent).toContain("Verrouillées");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("labels the mini map", async () => {
    const { root } = await mount("ts-mini-map", { model: summary(1).mini_map });
    expect(root.querySelector("svg")?.getAttribute("aria-label")).toBe("Position inconnue");
  });

  it("lays out facts as a description list", async () => {
    const { root } = await mount("ts-summary-strip", { facts: [{ label: "Distance", value: "10 km" }] });
    expect(root.querySelector("dt")?.textContent).toBe("Distance");
    expect(root.querySelector("dd")?.textContent).toBe("10 km");
  });
});
