import { describe, expect, it } from "vitest";
import { NO_FILTERS, href, listRoute, parseRoute } from "./routes.js";

describe("parseRoute", () => {
  it("reads every screen under /", () => {
    expect(parseRoute("/", "")).toEqual({ name: "home" });
    expect(parseRoute("/v/3", "")).toEqual({ name: "overview", vehicle: 3 });
    expect(parseRoute("/v/3/drives", "")).toEqual(listRoute("drives", 3));
    expect(parseRoute("/v/3/drives/41", "")).toEqual({ name: "drive", vehicle: 3, id: 41 });
    expect(parseRoute("/v/3/charges", "?from=2026-11-01&to=2026-12-01")).toEqual(
      listRoute("charges", 3, { from: "2026-11-01", to: "2026-12-01" }),
    );
    expect(parseRoute("/v/3/charges/7", "")).toEqual({ name: "charge", vehicle: 3, id: 7 });
    expect(parseRoute("/v/3/charges/new", "")).toEqual({ name: "charge-new", vehicle: 3 });
    expect(parseRoute("/v/3/drives/suspects", "")).toEqual({ name: "suspects", vehicle: 3 });
    expect(parseRoute("/v/3/stats", "?period=year&count=5")).toEqual({ name: "stats", vehicle: 3, period: "year", count: 5 });
    expect(parseRoute("/profile", "")).toEqual({ name: "profile" });
    expect(parseRoute("/settings", "")).toEqual({ name: "settings" });
    expect(parseRoute("/system", "")).toEqual({ name: "system" });
    expect(parseRoute("/connection", "")).toEqual({ name: "connection", vehicle: null });
    expect(parseRoute("/v/3/connection", "")).toEqual({ name: "connection", vehicle: 3 });
  });

  it("reads the tyres page of a car and nothing deeper", () => {
    expect(parseRoute("/v/3/tyres", "")).toEqual({ name: "tyres", vehicle: 3 });
    expect(href({ name: "tyres", vehicle: 3 })).toBe("/v/3/tyres");
    expect(parseRoute("/v/3/tyres/fl", "")).toEqual({ name: "missing" });
    expect(parseRoute("/v/0/tyres", "")).toEqual({ name: "missing" });
  });

  it("reads the console list filters and the cursor", () => {
    expect(
      parseRoute(
        "/v/3/drives",
        "?source=teslamate&min_km=1.5&min_s=60&suspect=no_energy&sort=distance&before=12.5&before_id=99",
      ),
    ).toEqual(
      listRoute("drives", 3, {
        source: "teslamate",
        minKm: 1.5,
        minS: 60,
        suspect: "no_energy",
        sort: "distance",
        before: "12.5",
        beforeId: 99,
      }),
    );
  });

  it("falls back to safe defaults for odd query values", () => {
    expect(parseRoute("/v/3/drives", "?from=2026-13-99&source=evil&sort=x&min_km=-4&before=<x>&before_id=1")).toEqual(
      listRoute("drives", 3),
    );
    expect(parseRoute("/v/3/drives", "?before=2026-11-01T00:00:00Z")).toEqual(listRoute("drives", 3));
    expect(parseRoute("/v/3/stats", "?period=decade&count=9999")).toEqual({
      name: "stats",
      vehicle: 3,
      period: "month",
      count: 12,
    });
  });

  it("reports unknown paths", () => {
    expect(parseRoute("/v/abc", "")).toEqual({ name: "missing" });
    expect(parseRoute("/debug", "")).toEqual({ name: "missing" });
    expect(parseRoute("/v/3/drives/new", "")).toEqual({ name: "missing" });
  });
});

describe("href", () => {
  it("builds the paths parseRoute reads", () => {
    const routes = [
      listRoute("drives", 3, { from: "2026-11-01", sort: "duration", before: "600", beforeId: 4 }),
      listRoute("charges", 3, { source: "manual" }),
      { name: "drive", vehicle: 3, id: 41 } as const,
      { name: "stats", vehicle: 3, period: "month", count: 12 } as const,
      { name: "connection", vehicle: null } as const,
      { name: "suspects", vehicle: 3 } as const,
      { name: "charge-new", vehicle: 3 } as const,
      { name: "settings" } as const,
      { name: "profile" } as const,
    ];
    for (const route of routes) {
      const url = new URL(href(route), "https://example.invalid");
      expect(parseRoute(url.pathname, url.search)).toEqual(route);
    }
    expect(href(listRoute("drives", 3, { from: "2026-11-01" }))).toBe("/v/3/drives?from=2026-11-01");
    expect(href({ name: "home" })).toBe("/");
    expect(NO_FILTERS.sort).toBe("start");
  });
});
