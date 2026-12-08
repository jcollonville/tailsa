import { render } from "lit";
import { describe, expect, it } from "vitest";
import { ICONS, icon } from "./icons.js";

function draw(name: keyof typeof ICONS, active: boolean): SVGSVGElement {
  const host = document.createElement("div");
  render(icon(name, active), host);
  const svg = host.querySelector("svg");
  if (svg === null) throw new Error("no svg");
  return svg;
}

describe("Lucide icons", () => {
  it("has the icons of the bottom bar", () => {
    for (const name of ["gauge", "route", "plug-zap", "chart-column", "circle-user"] as const) {
      expect(ICONS[name]).toBeTruthy();
    }
  });

  it("draws every icon with at least one shape", () => {
    for (const name of Object.keys(ICONS) as (keyof typeof ICONS)[]) {
      expect(draw(name, false).querySelectorAll("path, circle, rect").length, name).toBeGreaterThan(0);
    }
  });

  it("draws decorative 24 px line icons in the text colour", () => {
    const svg = draw("route", false);
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("focusable")).toBe("false");
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("fill")).toBe("none");
    expect(svg.getAttribute("stroke-width")).toBe("2");
    expect(svg.querySelectorAll("path, circle").length).toBeGreaterThan(0);
  });

  it("draws the active icon with a thicker stroke", () => {
    expect(draw("gauge", true).getAttribute("stroke-width")).toBe("2.5");
  });

  it("has toolbar and charge-type icons", () => {
    for (const name of ["list-filter", "ellipsis", "plus", "plug", "zap", "ev-charger", "circle"] as const) {
      expect(ICONS[name]).toBeTruthy();
    }
  });
});
