import { afterEach, describe, expect, it } from "vitest";
import type { TsOverviewMap } from "./ts-overview-map.js";
import "./ts-overview-map.js";

/**
 * The heading arrow of the overview marker: it turns clockwise from north (Tesla's GpsHeading is
 * 0 = north, 90 = east) about the centre of the position dot, and its base touches the dot.
 * happy-dom has no layout, so the geometry is read from the stylesheet.
 */
function cssOf(el: HTMLElement): string {
  const rules = (list: CSSRuleList): string =>
    Array.from(list)
      .map((r) => r.cssText + ("cssRules" in r ? rules((r as CSSGroupingRule).cssRules) : ""))
      .join("\n");
  return Array.from(el.shadowRoot?.adoptedStyleSheets ?? []).map((s) => rules(s.cssRules)).join("\n");
}

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (match === null) throw new Error(`no rule for ${selector}`);
  return match[1] ?? "";
}

const px = (body: string, prop: string): number => {
  const match = new RegExp(`(?:^|[;\\s])${prop}:\\s*(-?[\\d.]+)px`).exec(body);
  if (match === null) throw new Error(`no ${prop} in px`);
  return Number(match[1]);
};

async function mount(heading: number | null): Promise<TsOverviewMap> {
  const el = document.createElement("ts-overview-map");
  el.heading = heading;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("heading arrow of the overview marker", () => {
  it.each([0, 90, 225, 359])("turns by %i° clockwise", async (heading) => {
    const el = await mount(heading);
    const arrow = el.shadowRoot?.querySelector<HTMLElement>(".marker .heading");
    expect(arrow?.getAttribute("style")).toContain(`rotate(${heading}deg)`);
  });

  it("is not drawn when the heading is unknown", async () => {
    const el = await mount(null);
    expect(el.shadowRoot?.querySelector(".marker .heading")).toBeNull();
  });

  it("is a chevron pointing up at 0°", async () => {
    const el = await mount(0);
    const arrow = ruleBody(cssOf(el), ".marker .heading");
    // Tip at the top centre of the box, the back edge notched in the middle.
    expect(arrow).toMatch(/clip-path:\s*polygon\(50% 0(?:px)?, 100% 100%, 50% \d+%, 0(?:px)? 100%\)/);
  });

  it("turns about the centre of the position dot and touches its edge", async () => {
    const el = await mount(90);
    const css = cssOf(el);
    const arrow = ruleBody(css, ".marker .heading");
    const dot = ruleBody(css, ".dot");
    const left = px(arrow, "left");
    const top = px(arrow, "top");
    const height = px(arrow, "height");
    const origin = /transform-origin:\s*(-?[\d.]+)px\s+(-?[\d.]+)px/.exec(arrow);
    if (origin === null) throw new Error("no transform-origin");
    // The marker is a zero-size box on the position: the arrow's origin, in marker coordinates.
    expect(left + Number(origin[1])).toBe(0);
    expect(top + Number(origin[2])).toBe(0);
    // The base of the arrow (its bottom edge) is on the dot's edge, within 1 px.
    const dotRadius = px(dot, "width") / 2;
    expect(Math.abs(top + height + dotRadius)).toBeLessThanOrEqual(1);
  });
});
