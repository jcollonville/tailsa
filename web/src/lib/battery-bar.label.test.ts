import { describe, expect, it } from "vitest";
import { limitLabelShift } from "./battery-bar.js";

describe("limitLabelShift", () => {
  it("centers the label on the marker in the middle of the bar", () => {
    expect(limitLabelShift(50)).toBe(-50);
  });

  it("keeps the label inside the left edge at a low limit", () => {
    expect(limitLabelShift(5)).toBe(-5);
  });

  it("keeps the label inside the right edge at 100 %", () => {
    expect(limitLabelShift(100)).toBe(-100);
  });

  it("clamps out-of-range values", () => {
    expect(limitLabelShift(-10)).toBe(0);
    expect(limitLabelShift(140)).toBe(-100);
  });
});
