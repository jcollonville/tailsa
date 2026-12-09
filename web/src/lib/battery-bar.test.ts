import { describe, expect, it } from "vitest";
import { batteryBar } from "./battery-bar.js";

describe("batteryBar", () => {
  it("fills up to the level and marks the charge limit, the hatching starting at the marker", () => {
    expect(batteryBar(77, 90)).toEqual({ fill: 77, limit: 90, reserve: 10 });
  });

  it("keeps a visible stub for a nearly empty battery", () => {
    expect(batteryBar(1, null)).toEqual({ fill: 3, limit: null, reserve: 0 });
    expect(batteryBar(0, 80)).toEqual({ fill: 3, limit: 80, reserve: 20 });
  });

  it("clamps the level to 0–100 %", () => {
    expect(batteryBar(140, null)?.fill).toBe(100);
    expect(batteryBar(-5, null)?.fill).toBe(3);
  });

  it("has no marker for a limit of 100 % (or none, or nonsense)", () => {
    for (const limit of [100, 0, -1, null, Number.NaN]) {
      expect(batteryBar(50, limit)).toEqual({ fill: 50, limit: null, reserve: 0 });
    }
  });

  it("is empty without a level", () => {
    expect(batteryBar(null, 80)).toBeNull();
    expect(batteryBar(Number.NaN, 80)).toBeNull();
  });
});
