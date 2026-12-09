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

  const temps = (outside: (number | null)[], inside: (number | null)[]): ChartData => ({
    kind: "line",
    title: "Température",
    x: [0, 1, 2],
    xLabels: ["14:30", "14:31", "14:32"],
    xTitle: "Heure",
    series: [
      { label: "Extérieur", unit: "°C", decimals: 1, missing: "non mesurée", values: outside },
      { label: "Habitacle", unit: "°C", decimals: 1, missing: "non mesurée", values: inside },
    ],
  });

  it("only breaks the line when one measurement is missing, and names it", async () => {
    const { root } = await mount("ts-chart", { data: temps([4, null, 5], [19, 19.5, 20]) });
    expect(root.querySelectorAll("rect.missing")).toHaveLength(0);
    expect(root.querySelector(".legend")?.textContent).not.toContain("Hachures");
    expect(root.querySelector("path.line.s0")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    expect(root.querySelector(".summary")?.textContent).toContain("Non mesurée sur 1 point sur 3 (14:31).");
    expect([...root.querySelectorAll("tbody td")].map((cell) => cell.textContent)).toContain("non mesurée");
    expect(root.querySelector("tbody")?.textContent).not.toContain("—");
  });

  it("hatches the full height only where both measurements are missing", async () => {
    const { root } = await mount("ts-chart", { data: temps([4, null, 5], [19, null, 20]) });
    expect(root.querySelectorAll("rect.missing")).toHaveLength(1);
    expect(root.querySelector(".legend")?.textContent).toContain("Hachures : aucune mesure");
    expect(root.querySelector(".summary")?.textContent).toContain("Aucune mesure sur 1 point sur 3 (14:31) : zone hachurée.");
  });
});

describe("<ts-battery>", () => {
  it("announces level, limit and charging in text", async () => {
    const { root } = await mount("ts-battery", { level: 72, limit: 80, charging: true });
    expect(root.querySelector("[role=img]")?.getAttribute("aria-label")).toBe("Batterie 72 %, limite de charge 80 %, en charge");
  });
});

describe("<ts-battery> card look", () => {
  it("draws the fill up to the level, the marker at the limit and the hatching after it", async () => {
    const { root } = await mount("ts-battery", { level: 77, limit: 90, slim: true });
    const bar = root.querySelector<HTMLElement>(".bar");
    expect(bar?.classList.contains("slim")).toBe(true);
    expect(root.querySelector<HTMLElement>(".fill")?.style.width).toBe("77.0%");
    expect(root.querySelector<HTMLElement>(".limit")?.style.left).toBe("90.0%");
    expect(root.querySelector<HTMLElement>(".reserve")?.style.width).toBe("10.0%");
  });

  it("has no marker nor hatching without a limit, and keeps the default look unless asked", async () => {
    const { root } = await mount("ts-battery", { level: 50, limit: null });
    expect(root.querySelector(".limit")).toBeNull();
    expect(root.querySelector(".reserve")).toBeNull();
    expect(root.querySelector(".bar")?.classList.contains("slim")).toBe(false);
  });
});

describe("<ts-tabs>", () => {
  it("marks only the current link", async () => {
    const { root } = await mount("ts-tabs", {
      label: "Sections",
      items: [
        { label: "Trajets", href: "/v/1/drives", current: true },
        { label: "Charges", href: "/v/1/charges", current: false },
      ],
    });
    const links = [...root.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("aria-current"))).toEqual(["page", null]);
    expect(root.querySelector("nav")?.getAttribute("aria-label")).toBe("Sections");
  });
});

describe("rows and cards", () => {
  it("renders a drive as one link with places and figures", async () => {
    const { root } = await mount("ts-drive-row", { drive, href: "/v/1/drives/41", timeZone: "UTC" });
    const link = root.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/v/1/drives/41");
    expect(link?.textContent).toContain("Maison");
    expect(link?.textContent).toContain("Avenue Fictive");
    expect(link?.textContent).toContain("23,4");
    expect(root.querySelectorAll("a")).toHaveLength(1);
  });

  it("shows the mean outside temperature after the consumption, muted, or says it was not measured", async () => {
    const { root } = await mount("ts-drive-row", { drive, href: "/v/1/drives/41", timeZone: "UTC" });
    const stats = [...root.querySelectorAll(".stats-full > span")].map((span) => span.textContent.replace(/\s+/g, " ").trim());
    expect(stats.indexOf("Temp. ext.4 °C")).toBe(stats.findIndex((text) => text.startsWith("Conso.")) + 1);
    expect(root.querySelector(".stats-full .temp")?.classList.contains("muted")).toBe(true);
    const { root: bare } = await mount("ts-drive-row", { drive: { ...drive, outside_temp_avg_c: null }, href: "/x", timeZone: "UTC" });
    expect(bare.querySelector(".stats-full .temp")?.textContent).toBe("non mesurée");
  });

  it("on mobile markup, drive stats show battery and parenthetical usage only", async () => {
    const { root } = await mount("ts-drive-row", { drive, href: "/v/1/drives/41", timeZone: "UTC" });
    const compact = root.querySelector(".stats-compact");
    expect(compact).not.toBeNull();
    expect(compact?.textContent.replace(/\s+/g, " ").trim()).toMatch(/80 → 75\s*%/);
    expect(compact?.textContent).toMatch(/\(\s*\d+[\s\u202f]*Wh\/km\s*\)/);
    expect(compact?.textContent).not.toContain("Conso.");
    expect(compact?.textContent).not.toContain("Batterie");
    expect(compact?.textContent).not.toContain("Énergie");
  });

  it("renders a charge card with energy, duration, place and full-width SoC bar", async () => {
    const { root } = await mount("ts-charge-row", { charge, href: "/v/1/charges/7", timeZone: "UTC" });
    const text = root.querySelector("a")?.textContent ?? "";
    expect(text).toContain("+30,0");
    expect(text).toContain("Maison");
    expect(root.querySelector(".soc-foot svg.soc")).not.toBeNull();
    expect(root.querySelector(".soc-marks")?.textContent).toMatch(/40/);
    expect(root.querySelector(".soc-marks")?.textContent).toMatch(/80/);
    expect(root.querySelector('.soc-foot [data-kind="ac"]')).not.toBeNull();
  });

  it("marks Supercharger charges with the SOC icon on the SoC footer", async () => {
    const { root } = await mount("ts-charge-row", {
      charge: { ...charge, is_dc: true, charger_type: "Superchargeur" },
      href: "/v/1/charges/7",
      timeZone: "UTC",
    });
    expect(root.querySelector(".soc-foot svg.soc")).not.toBeNull();
    expect(root.querySelector('.soc-foot [data-kind="supercharger"]')).not.toBeNull();
  });

  it("shows the vehicle card with status text and facts", async () => {
    const { root } = await mount("ts-vehicle-card", { summary: summary(1) });
    expect(root.querySelector("h2")?.textContent).toContain("Voiture A");
    expect(root.querySelector(".chip")?.textContent).toContain("Garée");
    expect(root.querySelector("dl")?.textContent).toContain("Verrouillées");
    expect(root.querySelector("dl")?.textContent).toContain("Distance");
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

  it("keeps a compact visible value and a spoken form for screen readers", async () => {
    const { root } = await mount("ts-summary-strip", {
      facts: [{ label: "Dénivelé", value: "+20 m / −10 m", spoken: "montée 20 m, descente 10 m" }],
    });
    const visible = root.querySelector("[aria-hidden=true]");
    const spoken = root.querySelector(".visually-hidden");
    expect(visible?.textContent).toBe("+20 m / −10 m");
    expect(spoken?.textContent).toBe("montée 20 m, descente 10 m");
    expect(root.querySelector("dd")?.textContent).toContain("montée 20 m, descente 10 m");
  });

  it("can lay out facts in a horizontally scrollable compact row", async () => {
    const { root, el } = await mount("ts-summary-strip", {
      facts: [
        { label: "Trajets", value: "12" },
        { label: "Distance", value: "100 km" },
        { label: "Énergie", value: "20 kWh" },
      ],
    });
    el.setAttribute("compact", "");
    await el.updateComplete;
    const scroller = root.querySelector(".scroller");
    expect(scroller).not.toBeNull();
    if (scroller === null) return;
    expect(getComputedStyle(scroller).overflowX).toMatch(/auto|scroll/);
  });
});

describe("<ts-battery> limit label", () => {
  const text = (el: Element | null | undefined) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";

  it("writes the charge limit in small text under the marker, aligned on it, hidden from readers", async () => {
    const { root } = await mount("ts-battery", { level: 62, limit: 80, slim: true, limitLabel: true });
    const label = root.querySelector<HTMLElement>(".limit-label");
    expect(text(label)).toBe("Limite de charge 80 %");
    expect(label?.getAttribute("aria-hidden")).toBe("true");
    expect(label?.style.left).toBe("80.0%");
    expect(label?.style.transform).toBe("translateX(-80.0%)");
    expect(root.querySelector(".bar")?.getAttribute("aria-label")).toContain("limite de charge 80 %");
  });

  it("draws no label without the option, or without a marker", async () => {
    const plain = await mount("ts-battery", { level: 62, limit: 80, slim: true });
    expect(plain.root.querySelector(".limit-label")).toBeNull();
    document.body.replaceChildren();
    const none = await mount("ts-battery", { level: 62, limit: null, slim: true, limitLabel: true });
    expect(none.root.querySelector(".limit-label")).toBeNull();
  });
});
