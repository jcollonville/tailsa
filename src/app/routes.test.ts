import { describe, expect, it } from "vitest";
import { href, parseRoute } from "./routes.js";

describe("parseRoute", () => {
  it("reads every screen under /app/", () => {
    expect(parseRoute("/app/", "")).toEqual({ name: "home" });
    expect(parseRoute("/app/v/3", "")).toEqual({ name: "overview", vehicle: 3 });
    expect(parseRoute("/app/v/3/drives", "?page=2")).toEqual({ name: "drives", vehicle: 3, page: 2, from: null, to: null });
    expect(parseRoute("/app/v/3/drives/41", "")).toEqual({ name: "drive", vehicle: 3, id: 41 });
    expect(parseRoute("/app/v/3/charges", "?from=2026-11-01&to=2026-12-01")).toEqual({
      name: "charges",
      vehicle: 3,
      page: 1,
      from: "2026-11-01",
      to: "2026-12-01",
    });
    expect(parseRoute("/app/v/3/charges/7", "")).toEqual({ name: "charge", vehicle: 3, id: 7 });
    expect(parseRoute("/app/v/3/stats", "?period=year&count=5")).toEqual({ name: "stats", vehicle: 3, period: "year", count: 5 });
  });

  it("falls back to safe defaults for odd query values", () => {
    expect(parseRoute("/app/v/3/drives", "?page=-4&from=2026-13-99")).toEqual({
      name: "drives",
      vehicle: 3,
      page: 1,
      from: null,
      to: null,
    });
    expect(parseRoute("/app/v/3/stats", "?period=decade&count=9999")).toEqual({
      name: "stats",
      vehicle: 3,
      period: "month",
      count: 12,
    });
  });

  it("reports unknown paths", () => {
    expect(parseRoute("/app/v/abc", "")).toEqual({ name: "missing" });
    expect(parseRoute("/app/settings", "")).toEqual({ name: "missing" });
  });
});

describe("href", () => {
  it("builds the paths parseRoute reads", () => {
    expect(href({ name: "drives", vehicle: 3, page: 2, from: "2026-11-01", to: null })).toBe("/app/v/3/drives?page=2&from=2026-11-01");
    expect(href({ name: "drive", vehicle: 3, id: 41 })).toBe("/app/v/3/drives/41");
    expect(href({ name: "stats", vehicle: 3, period: "month", count: 12 })).toBe("/app/v/3/stats");
    expect(href({ name: "home" })).toBe("/app/");
  });
});
