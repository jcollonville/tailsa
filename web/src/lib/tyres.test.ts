import { describe, expect, it } from "vitest";
import { LOW_BAR, MAX_SPREAD_BAR, ON_TARGET_BAR, RECOMMENDED_TOLERANCE_BAR, WHEELS, hasReadings, latestSeen, readingAge, tyreSummary, wheelReadings } from "./tyres.js";

const even = { front_left: 2.9, front_right: 2.9, rear_left: 2.95, rear_right: 2.9 };

describe("tyre readings", () => {
  it("always gives the four wheels, front first, left before right", () => {
    expect(WHEELS).toEqual(["front_left", "front_right", "rear_left", "rear_right"]);
    expect(wheelReadings(even).map((r) => [r.wheel, r.bar])).toEqual([
      ["front_left", 2.9],
      ["front_right", 2.9],
      ["rear_left", 2.95],
      ["rear_right", 2.9],
    ]);
    expect(wheelReadings(null)).toHaveLength(4);
    expect(wheelReadings(undefined).every((r) => r.bar === null && r.status === "unknown")).toBe(true);
  });

  it("keeps the thresholds of the overview card", () => {
    expect(LOW_BAR).toBe(2.6);
    expect(MAX_SPREAD_BAR).toBe(0.3);
  });

  it("marks wheels in range as ok", () => {
    expect(wheelReadings(even).map((r) => r.status)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("flags a wheel under the low threshold", () => {
    const [fl] = wheelReadings({ ...even, front_left: 2.5 });
    expect(fl?.status).toBe("low");
    expect(wheelReadings({ ...even, front_left: LOW_BAR }).at(0)?.status).not.toBe("low");
  });

  it("flags a wheel far below the others even above the low threshold", () => {
    const readings = wheelReadings({ front_left: 2.65, front_right: 3.1, rear_left: 3.1, rear_right: 3.0 });
    expect(readings.map((r) => r.status)).toEqual(["uneven", "ok", "ok", "ok"]);
    expect(readings[0]?.gap).toBeCloseTo(0.45);
    expect(readings[1]?.gap).toBe(0);
  });

  it("does not flag a spread of exactly the maximum, whatever the float rounding", () => {
    expect(wheelReadings({ front_left: 2.7, front_right: 3.0, rear_left: 3.0, rear_right: 3.0 })[0]?.status).toBe("ok");
    expect(wheelReadings({ front_left: 2.8, front_right: 3.1, rear_left: 3.1, rear_right: 3.1 })[0]?.status).toBe("ok");
  });

  it("leaves missing wheels unknown and judges the others", () => {
    const readings = wheelReadings({ front_left: 2.9, front_right: null, rear_left: 2.2 });
    expect(readings.map((r) => r.status)).toEqual(["ok", "unknown", "low", "unknown"]);
    expect(readings[1]?.bar).toBeNull();
    expect(readings[1]?.gap).toBeNull();
  });

  it("ignores non-finite values", () => {
    expect(wheelReadings({ ...even, rear_left: Number.NaN }).at(2)).toMatchObject({ bar: null, status: "unknown" });
  });
});

describe("tyre summary", () => {
  it("gives the lowest pressure and whether all is fine", () => {
    expect(tyreSummary(even)).toEqual({ lowest: 2.9, ok: true, known: 4 });
    expect(tyreSummary({ ...even, rear_right: 2.5 })).toEqual({ lowest: 2.5, ok: false, known: 4 });
    expect(tyreSummary({ ...even, rear_right: 2.5 }).ok).toBe(false);
  });

  it("is not ok when the spread is too wide", () => {
    expect(tyreSummary({ front_left: 2.7, front_right: 3.1, rear_left: 3.1, rear_right: 3.1 }).ok).toBe(false);
  });

  it("has nothing to say without readings", () => {
    expect(tyreSummary(null)).toEqual({ lowest: null, ok: false, known: 0 });
    expect(tyreSummary({})).toEqual({ lowest: null, ok: false, known: 0 });
  });

  it("detects whether there is any reading", () => {
    expect(hasReadings(even)).toBe(true);
    expect(hasReadings({ rear_left: 2.8 })).toBe(true);
    expect(hasReadings({ front_left: null })).toBe(false);
    expect(hasReadings(null)).toBe(false);
  });
});

describe("age of the readings", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  it("is fresh within a day", () => {
    expect(readingAge("2026-12-08T11:55:00Z", now)).toBe("fresh");
    expect(readingAge("2026-12-07T12:00:01Z", now)).toBe("fresh");
  });
  it("is stale after a day", () => {
    expect(readingAge("2026-12-07T11:59:59Z", now)).toBe("stale");
    expect(readingAge("2026-11-01T00:00:00Z", now)).toBe("stale");
  });
  it("is unknown without a usable date", () => {
    expect(readingAge(null, now)).toBe("unknown");
    expect(readingAge(undefined, now)).toBe("unknown");
    expect(readingAge("n'importe quoi", now)).toBe("unknown");
  });
});

const seen = (at: string | null, soft: boolean | null = false, hard: boolean | null = false) => ({ last_seen_at: at, soft_warning: soft, hard_warning: hard });
const detail = (front = 2.9, rear = 3.1) => ({
  front_left: seen("2026-12-08T09:00:00Z"),
  front_right: seen("2026-12-08T09:01:00Z"),
  rear_left: seen("2026-12-08T08:59:00Z"),
  rear_right: seen("2026-12-08T09:00:30Z"),
  recommended_front_bar: front,
  recommended_rear_bar: rear,
});

describe("tyre detail from the car", () => {
  it("keeps the tolerance under the recommended pressure and the on-target band", () => {
    expect(RECOMMENDED_TOLERANCE_BAR).toBe(0.2);
    expect(ON_TARGET_BAR).toBe(0.05);
  });

  it("gives each wheel its own time, and none when the server sends none", () => {
    expect(wheelReadings(even, detail()).map((r) => r.seenAt)).toEqual([
      "2026-12-08T09:00:00Z",
      "2026-12-08T09:01:00Z",
      "2026-12-08T08:59:00Z",
      "2026-12-08T09:00:30Z",
    ]);
    for (const none of [undefined, null, {}]) expect(wheelReadings(even, none).every((r) => r.seenAt === null && r.warning === null && r.recommended === null)).toBe(true);
    expect(wheelReadings(even, { front_left: seen("pas une date") }).at(0)?.seenAt).toBeNull();
  });

  it("compares each wheel with its own axle's recommended pressure", () => {
    const readings = wheelReadings({ front_left: 2.8, front_right: 2.9, rear_left: 3.2, rear_right: 3.05 }, detail());
    expect(readings.map((r) => r.recommended)).toEqual([2.9, 2.9, 3.1, 3.1]);
    expect(readings.map((r) => r.vsRecommended?.toFixed(2))).toEqual(["-0.10", "0.00", "0.10", "-0.05"]);
  });

  it("prefers the recommended pressure to the fixed threshold for the low status", () => {
    // 2.65 bar is above 2.6 but 0.25 under a 2.9 bar recommendation: low.
    const tyres = { front_left: 2.65, front_right: 2.9, rear_left: 2.9, rear_right: 2.9 };
    expect(wheelReadings(tyres).at(0)?.status).toBe("ok");
    expect(wheelReadings(tyres, detail(2.9, 2.9)).at(0)?.status).toBe("low");
    // Exactly the tolerance under is still fine, whatever the float rounding.
    expect(wheelReadings({ ...tyres, front_left: 2.7 }, detail(2.9, 2.9)).at(0)?.status).toBe("ok");
    // A tyre that the fixed threshold would flag but sits near its recommendation is fine (a 2.5 bar car).
    expect(wheelReadings({ front_left: 2.5, front_right: 2.5, rear_left: 2.5, rear_right: 2.5 }, detail(2.5, 2.5)).map((r) => r.status)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("falls back to the fixed threshold on the axle without a recommendation", () => {
    const tyres = { front_left: 2.5, front_right: 2.9, rear_left: 2.5, rear_right: 2.9 };
    const only = { ...detail(), recommended_front_bar: 2.5, recommended_rear_bar: null };
    const readings = wheelReadings(tyres, only);
    expect(readings.map((r) => r.status)).toEqual(["uneven", "ok", "low", "ok"]);
    expect(readings.map((r) => r.recommended)).toEqual([2.5, 2.5, null, null]);
    expect(readings[2]?.vsRecommended).toBeNull();
    expect(wheelReadings(tyres, { ...only, recommended_front_bar: 0 }).at(0)?.recommended).toBeNull();
    expect(wheelReadings(tyres, { ...only, recommended_front_bar: Number.NaN }).at(0)?.recommended).toBeNull();
  });

  it("raises the car's own warning, hard before soft, without hiding a low pressure", () => {
    const tyres = { front_left: 2.9, front_right: 2.9, rear_left: 2.9, rear_right: 2.4 };
    const warned = {
      ...detail(),
      front_left: seen(null, true, false),
      front_right: seen(null, true, true),
      rear_left: seen(null, null, null),
      rear_right: seen(null, true, false),
    };
    const readings = wheelReadings(tyres, warned);
    expect(readings.map((r) => r.warning)).toEqual(["soft", "hard", null, "soft"]);
    expect(readings.map((r) => r.status)).toEqual(["alert", "alert", "ok", "low"]);
  });

  it("a car warning makes the overview card ask for a check even when the pressures look right", () => {
    expect(tyreSummary(even, { ...detail(), front_left: seen(null, true, false) }).ok).toBe(false);
    expect(tyreSummary(even, detail(2.9, 2.9)).ok).toBe(true);
    expect(tyreSummary({ ...even, front_left: 2.65 }, detail()).ok).toBe(false);
  });

  it("finds the most recent measure among the wheels", () => {
    expect(latestSeen(wheelReadings(even, detail()))).toBe("2026-12-08T09:01:00Z");
    expect(latestSeen(wheelReadings(even, null))).toBeNull();
    expect(latestSeen(wheelReadings({ ...even, front_right: null }, detail()))).toBe("2026-12-08T09:00:30Z");
  });
});
