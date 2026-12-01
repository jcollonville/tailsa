import { describe, expect, it } from "vitest";
import { cursorText, minuteStep, positionAt, spokenClock } from "./drive-cursor.js";

const at = (minute: number, second = 0) =>
  `2026-11-30T13:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}Z`;
const samples = [0, 20, 40, 60, 80, 100, 120, 200].map((s) => ({
  recorded_at: at(30 + Math.floor(s / 60), s % 60),
  speed_kmh: 87.4,
  battery_level: 62.2,
}));

describe("drive cursor", () => {
  it("speaks the time, speed and battery", () => {
    expect(spokenClock(at(32), "Europe/Paris")).toBe("14 h 32");
    expect(cursorText({ recorded_at: at(32), speed_kmh: 87.4, battery_level: 62.2 }, "Europe/Paris")).toBe("14 h 32, 87 km/h, 62 %");
    expect(cursorText(undefined, "Europe/Paris")).toBe("");
  });

  it("moves one minute with PageUp/PageDown and stops at the ends", () => {
    expect(minuteStep(samples, 0, 1)).toBe(3);
    expect(minuteStep(samples, 3, 1)).toBe(6);
    expect(minuteStep(samples, 6, 1)).toBe(7);
    expect(minuteStep(samples, 7, 1)).toBe(7);
    expect(minuteStep(samples, 7, -1)).toBe(6);
    expect(minuteStep(samples, 3, -1)).toBe(0);
    expect(minuteStep(samples, 0, -1)).toBe(0);
  });

  it("finds the map position nearest in time", () => {
    const route = [
      { recorded_at: at(30), latitude: 1, longitude: 2 },
      { recorded_at: at(31), latitude: 3, longitude: 4 },
      { recorded_at: at(33), latitude: 5, longitude: 6 },
    ];
    expect(positionAt(route, at(30, 20))).toEqual([2, 1]);
    expect(positionAt(route, at(31, 10))).toEqual([4, 3]);
    expect(positionAt(route, at(32, 40))).toEqual([6, 5]);
    expect(positionAt(route, at(59))).toEqual([6, 5]);
    expect(positionAt([], at(30))).toBeNull();
  });
});
