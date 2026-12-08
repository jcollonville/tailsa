import { describe, expect, it } from "vitest";
import { parentOf } from "./back.js";

const none = new Map<string, string>();

describe("parentOf", () => {
  it("leads from a detail to its list, keeping the last filters", () => {
    expect(parentOf({ name: "drive", vehicle: 2, id: 9 }, 1, none)).toEqual({ href: "/v/2/drives", label: "nav.drives" });
    const last = new Map([["charges:2", "/v/2/charges?source=manual"]]);
    expect(parentOf({ name: "charge", vehicle: 2, id: 4 }, 1, last)).toEqual({ href: "/v/2/charges?source=manual", label: "nav.charges" });
    expect(parentOf({ name: "charge-new", vehicle: 2 }, 1, last)?.href).toBe("/v/2/charges?source=manual");
    expect(parentOf({ name: "suspects", vehicle: 2 }, 1, none)?.label).toBe("nav.drives");
  });

  it("leads from a section to the overview, and from the overview to the fleet only with several cars", () => {
    expect(parentOf({ name: "stats", vehicle: 3, period: "month", count: 12 }, 1, none)).toEqual({ href: "/v/3", label: "nav.overview" });
    expect(parentOf({ name: "tyres", vehicle: 3 }, 1, none)).toEqual({ href: "/v/3", label: "nav.overview" });
    expect(parentOf({ name: "overview", vehicle: 3 }, 1, none)).toBeNull();
    expect(parentOf({ name: "overview", vehicle: 3 }, 2, none)).toEqual({ href: "/", label: "nav.fleet" });
    expect(parentOf({ name: "home" }, 2, none)).toBeNull();
  });

  it("leads from account pages to the profile hub", () => {
    expect(parentOf({ name: "settings" }, 2, none)).toEqual({ href: "/profile", label: "nav.profile" });
    expect(parentOf({ name: "users" }, 1, none)?.href).toBe("/profile");
    expect(parentOf({ name: "connection", vehicle: 1 }, 1, none)).toEqual({ href: "/profile", label: "nav.profile" });
    expect(parentOf({ name: "profile" }, 2, none)).toEqual({ href: "/", label: "nav.fleet" });
    expect(parentOf({ name: "profile" }, 1, none)).toBeNull();
  });
});
