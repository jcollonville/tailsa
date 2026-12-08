import { describe, expect, it } from "vitest";
import { centreShift, markerPadding, markerTarget } from "./map-offset.js";

describe("markerPadding", () => {
  it("gives no padding when the marker stays at the centre", () => {
    expect(markerPadding({ width: 300, height: 150 }, { x: 150, y: 75 })).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("pads the right and the bottom to move the centre up and to the left", () => {
    // Centre moves by half the padding difference: right 200 → x = (300 - 200) / 2 = 50.
    expect(markerPadding({ width: 300, height: 150 }, { x: 50, y: 45 })).toEqual({ top: 0, right: 200, bottom: 60, left: 0 });
  });

  it("never pads more than the map minus a margin, so the viewport keeps a size", () => {
    const pad = markerPadding({ width: 100, height: 80 }, { x: -500, y: -500 });
    expect(pad.right).toBeLessThanOrEqual(100 - 32);
    expect(pad.bottom).toBeLessThanOrEqual(80 - 32);
  });
});

describe("markerTarget", () => {
  it("puts the marker in the middle of the left strip the car does not cover", () => {
    // Car on the right, 75 % of the width: the free strip is the left 25 %.
    const target = markerTarget({ width: 320, height: 140 }, { left: 80, top: 40 });
    expect(target.x).toBeCloseTo(40, 5);
  });

  it("puts the marker in the middle of the band above the car when that band is tall enough", () => {
    const target = markerTarget({ width: 320, height: 200 }, { left: 80, top: 90 });
    expect(target.y).toBeCloseTo(45, 5);
  });

  it("keeps the marker in the left strip, a bit above the middle, when the car reaches the top", () => {
    const target = markerTarget({ width: 320, height: 140 }, { left: 80, top: 10 });
    expect(target.x).toBeCloseTo(40, 5);
    expect(target.y).toBeLessThan(70);
    expect(target.y).toBeGreaterThanOrEqual(20);
  });

  it("centres the marker when there is no car image", () => {
    expect(markerTarget({ width: 320, height: 140 }, null)).toEqual({ x: 160, y: 70 });
  });
});

describe("centreShift", () => {
  it("moves the centre of the drawn mini-map to the target", () => {
    expect(centreShift({ width: 320, height: 140 }, { x: 40, y: 53 })).toEqual({ x: -120, y: -17 });
  });
});
