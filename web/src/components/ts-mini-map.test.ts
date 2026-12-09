import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import "./ts-mini-map.js";
import "../screens/screen-overview.js";

/** CSS text of every adopted rule of a mounted element, nested @media rules included. */
async function cssOf(tag: string): Promise<string> {
  const el = document.createElement(tag) as HTMLElement & { updateComplete: Promise<boolean> };
  document.body.append(el);
  await el.updateComplete;
  const rules = (list: CSSRuleList): string =>
    Array.from(list)
      .map((r) => r.cssText + ("cssRules" in r ? rules((r as CSSGroupingRule).cssRules) : ""))
      .join("\n");
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return Array.from(root.adoptedStyleSheets).map((s) => rules(s.cssRules)).join("\n");
}

/** Body of the first rule whose selector list is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (match === null) throw new Error(`no rule for ${selector}`);
  return match[1] ?? "";
}

describe("mini-map background", () => {
  it("draws no background rectangle under the roads, car and scale", async () => {
    const el = document.createElement("ts-mini-map");
    el.model = { empty: false, roads: ["M0 110 L360 110"], moving: false, width: 360, height: 220, scale_m: 200, scale_width: 60 };
    document.body.append(el);
    await el.updateComplete;
    const svg = el.shadowRoot?.querySelector("svg");
    if (!svg) throw new Error("no svg");
    expect(svg.querySelector("rect")).toBeNull();
    expect(svg.querySelectorAll("path.road")).toHaveLength(1);
    expect(el.shadowRoot?.querySelector("ts-heading-puck")).not.toBeNull();
    expect(svg.querySelector(".scale")).not.toBeNull();
  });
});

describe("overview mini-map container", () => {
  it("has no background, border, shadow or corner radius around the map", async () => {
    const css = await cssOf("screen-overview");
    const where = ruleBody(css, "a.where");
    expect(where).not.toMatch(/background(-color)?:/);
    expect(where).not.toMatch(/(^|\s)border(-[a-z]+)?:/);
    expect(where).not.toMatch(/box-shadow:/);
    expect(where).not.toMatch(/border-radius:/);
  });
});

describe("overview: car over the basemap", () => {
  it("draws the car at 74% of the width, on the right and at the bottom, above the map", async () => {
    const css = await cssOf("screen-overview");
    const side = ruleBody(css, ".side");
    expect(side).toMatch(/width:\s*74%/);
    expect(side).toMatch(/justify-self:\s*end/);
    expect(side).toMatch(/align-content:\s*end/);
    expect(side).toMatch(/z-index:\s*1/);
    expect(ruleBody(css, "a.where .map-layer")).toMatch(/z-index:\s*0/);
  });

  it("keeps the scene a third shorter than before: 137 px, 135 px from 900 px", async () => {
    const css = await cssOf("screen-overview");
    expect(ruleBody(css, "a.where .scene")).toMatch(/min-height:\s*137px/);
    expect(ruleBody(css, ".side")).toMatch(/height:\s*137px/);
    const desktop = css.slice(css.indexOf("@media (min-width: 900px)"));
    expect(desktop).toMatch(/a\.where \.scene\s*\{\s*min-height:\s*135px/);
    expect(desktop).toMatch(/\.side\s*\{\s*height:\s*135px/);
  });

  it("sizes the car by the scene height so it stays whole, right and bottom aligned", () => {
    // happy-dom drops min(); the stylesheet source keeps it.
    const source = readFileSync(join(process.cwd(), "src/screens/screen-overview.ts"), "utf8");
    expect(source).toMatch(/\.side ts-car-image \{\s*width: min\(100%, calc\(137px \* 16 \/ 7\)\);/);
    const desktop = source.slice(source.indexOf("@media (min-width: 900px)"));
    expect(desktop).toMatch(/\.side ts-car-image \{\s*width: min\(100%, calc\(135px \* 16 \/ 7\)\);/);
  });

  it("fades the basemap out to the right and to the bottom, with two intersected masks", async () => {
    const css = await cssOf("screen-overview");
    const layer = ruleBody(css, "a.where .map-layer");
    // happy-dom drops the -webkit- prefixed duplicates; the standard properties carry the same gradients.
    expect(layer).toMatch(/(?<!-)mask-image:\s*linear-gradient\(to right,[^;]*\),\s*linear-gradient\(to bottom,/);
    expect(layer).toMatch(/(?<!-)mask-composite:\s*intersect/);
  });
});
