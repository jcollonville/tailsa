import { describe, expect, it } from "vitest";
import { contrastRatio, parseHex } from "./contrast.js";

describe("contrastRatio", () => {
  it("is 21 for black on white", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  it("is symmetric", () => {
    expect(contrastRatio("#3e6ae1", "#ffffff")).toBeCloseTo(contrastRatio("#ffffff", "#3e6ae1"), 10);
  });

  it("is 1 for identical colours", () => {
    expect(contrastRatio("#777777", "#777777")).toBe(1);
  });
});

describe("parseHex", () => {
  it("reads six-digit hex", () => {
    expect(parseHex("#ff8000")).toEqual([255, 128, 0]);
  });

  it("rejects anything else", () => {
    expect(() => parseHex("rgb(0,0,0)")).toThrow();
    expect(() => parseHex("#fff")).toThrow();
  });
});
