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
    expect(svg.querySelector("circle.car")).not.toBeNull();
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
