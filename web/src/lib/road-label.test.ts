import { describe, expect, it } from "vitest";
import { roadLabel, type RoadFeature } from "./road-label.js";

const road = (properties: RoadFeature["properties"]): RoadFeature => ({ sourceLayer: "transportation", properties });

describe("roadLabel", () => {
  it("shows the road number, as the map prints it", () => {
    expect(roadLabel([road({ class: "primary", ref: "D 935", name: "Route Fictive" })])).toBe("D 935");
  });

  it("falls back to the street name when the road has no number", () => {
    expect(roadLabel([road({ class: "residential", name: "Rue des Tests" })])).toBe("Rue des Tests");
  });

  it("prefers the most important road under the position", () => {
    expect(
      roadLabel([road({ class: "service", name: "Allée X" }), road({ class: "primary", ref: "D 1" }), road({ class: "tertiary", ref: "D 22" })]),
    ).toBe("D 1");
  });

  it("ignores what is not a named road (paths, rails, other layers)", () => {
    expect(roadLabel([road({ class: "rail", name: "Ligne" }), { sourceLayer: "water", properties: { name: "Lac" } }, road({ class: "primary" })])).toBeNull();
    expect(roadLabel([])).toBeNull();
  });

  it("keeps the first number of a multi-number road", () => {
    expect(roadLabel([road({ class: "trunk", ref: "N 25;D 1025" })])).toBe("N 25");
  });

  it("does not trust a label that is too long for a chip", () => {
    expect(roadLabel([road({ class: "primary", ref: "x".repeat(40) })])).toBeNull();
  });
});
