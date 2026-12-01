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

  it("adds the temperatures when the drive measured them", () => {
    const sample = { recorded_at: at(32), speed_kmh: 87.4, battery_level: 62.2, outside_temp_c: 4.2, inside_temp_c: 19.4 };
    expect(cursorText(sample, "Europe/Paris", true)).toBe("14 h 32, 87 km/h, 62 %, extérieur 4 °C, habitacle 19 °C");
    expect(cursorText({ recorded_at: at(32), outside_temp_c: -0.4, inside_temp_c: null }, "Europe/Paris", true)).toBe(
      "14 h 32, extérieur 0 °C, habitacle non mesurée",
    );
    expect(cursorText(sample, "Europe/Paris", false)).toBe("14 h 32, 87 km/h, 62 %");
  });

  it("adds the altitude when the drive has some", () => {
    expect(cursorText({ recorded_at: at(32), speed_kmh: 87.4, battery_level: 62.2, elevation_m: 112 }, "Europe/Paris", false, true)).toBe(
      "14 h 32, 87 km/h, 62 %, altitude 112 m",
    );
    expect(cursorText({ recorded_at: at(32), elevation_m: null }, "Europe/Paris", false, true)).toBe("14 h 32, altitude non mesurée");
    expect(cursorText({ recorded_at: at(32), elevation_m: 112 }, "Europe/Paris", false, false)).toBe("14 h 32");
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
