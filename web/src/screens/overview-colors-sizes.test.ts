import { afterEach, describe, expect, it } from "vitest";
import type { Summary } from "../api/client.js";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";
import "./screen-location.js";
import "../components/ts-vehicle-card.js";

async function mountOverview(patch: (car: Summary) => Summary) {
  const el = document.createElement("screen-overview");
  Object.assign(el, { api: fakeApi({ summary: (id: number) => Promise.resolve(patch(summary(id))) }), vehicle: 1 });
  document.body.append(el);
  await settle(el);
  return el;
}

const withLive = (live: Partial<Summary["live"]>, top: Partial<Summary> = {}) => (car: Summary) => ({
  ...car,
  ...top,
  live: { ...car.live, ...live },
});

function cssOf(el: Element): string {
  const ctor = el.constructor as unknown as { styles: { cssText: string } | { cssText: string }[] };
  const styles = Array.isArray(ctor.styles) ? ctor.styles : [ctor.styles];
  return styles.map((s) => s.cssText).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Declarations of the rules whose selector list contains `selector` exactly. */
function declarations(cssText: string, selector: string): string {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cssText)) !== null) {
    if ((m[1] as string).split(",").map((s) => s.trim()).includes(selector)) out.push(m[2] as string);
  }
  return out.join(";");
}

const classes = (el: Element | null | undefined) => [...(el?.classList ?? [])];

afterEach(() => {
  document.body.replaceChildren();
});

describe("overview quick buttons: lock and climate colours", () => {
  it("paints the lock green when the car is unlocked", async () => {
    const el = await mountOverview(withLive({ locked: false }));
    const lock = classes(el.shadowRoot?.querySelector(".quick button.lock"));
    expect(lock).toContain("unlocked");
    expect(lock).not.toContain("locked");
    expect(declarations(cssOf(el), ".quick button.unlocked")).toMatch(/color:\s*var\(--ts-success\)/);
  });

  it("paints the lock red when the car is locked", async () => {
    const el = await mountOverview(withLive({ locked: true }));
    const lock = classes(el.shadowRoot?.querySelector(".quick button.lock"));
    expect(lock).toContain("locked");
    expect(lock).not.toContain("unlocked");
    expect(declarations(cssOf(el), ".quick button.locked")).toMatch(/color:\s*var\(--ts-danger\)/);
  });

  it("paints the climate button blue when the climate is on", async () => {
    const el = await mountOverview(withLive({ climate_on: true, sentry: true }));
    const climate = classes(el.shadowRoot?.querySelector(".quick button.climate"));
    expect(climate).toContain("on");
    expect(declarations(cssOf(el), ".quick button.climate.on")).toMatch(/color:\s*var\(--ts-climate\)/);
  });
});

describe("overview: battery percentage smaller, speed larger", () => {
  it("reduces the battery percentage text by 20 %", async () => {
    const el = await mountOverview(withLive({}));
    expect(declarations(cssOf(el), ".soc .num")).toMatch(/font-size:\s*clamp\(2\.2rem,\s*1\.76rem \+ 2\.4vw,\s*2\.8rem\)/);
  });

  it("enlarges the speed under « En route » by 20 %, and not the place", async () => {
    const el = await mountOverview(withLive({ speed_kmh: 72 }, { status: "driving" }));
    const speed = el.shadowRoot?.querySelector(".driving-line .speed-value");
    expect(speed?.textContent.replace(/\s+/g, " ").trim()).toMatch(/^72\skm\/h$/);
    expect(el.shadowRoot?.querySelectorAll(".driving-line .speed-value")).toHaveLength(1);
    expect(declarations(cssOf(el), ".status .driving-line .speed-value")).toMatch(
      /font-size:\s*calc\(var\(--ts-text-xs\) \* 1\.2\)/,
    );
  });
});

describe("overview: abbreviated inside and outside temperature labels", () => {
  it("shows « Int. » and « Ext. » with the full word for assistive technology", async () => {
    const el = await mountOverview(withLive({ inside_temp_c: 21, outside_temp_c: 8 }));
    const lines = [...(el.shadowRoot?.querySelectorAll(".temps .line") ?? [])];
    const visible = lines.map((l) => l.querySelector(".temp-label")?.textContent.trim());
    const full = lines.map((l) => l.querySelector(".visually-hidden")?.textContent.trim());
    const titles = lines.map((l) => l.getAttribute("title"));
    expect(visible).toEqual(["Int.", "Ext."]);
    expect(full).toEqual(["intérieur", "extérieur"]);
    expect(titles).toEqual(["intérieur", "extérieur"]);
  });
});

describe("location page and vehicle card: driving speed 20 % larger", () => {
  it("enlarges the speed row of the location page", () => {
    const el = document.createElement("screen-location");
    document.body.append(el);
    expect(declarations(cssOf(el), ".speed-item .driving-value")).toMatch(/font-size:\s*1\.2em/);
  });

  it("enlarges « Roule à … » on the vehicle card", () => {
    const el = document.createElement("ts-vehicle-card");
    document.body.append(el);
    expect(declarations(cssOf(el), ".note .driving-value")).toMatch(/font-size:\s*1\.2em/);
  });
});
