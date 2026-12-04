import { describe, expect, it } from "vitest";
import { chargeKind } from "./charge-kind.js";

describe("chargeKind", () => {
  it("detects Tesla Superchargers from charger_type", () => {
    expect(chargeKind({ charger_type: "Superchargeur", is_dc: true })).toBe("supercharger");
    expect(chargeKind({ charger_type: "Tesla Supercharger", is_dc: true })).toBe("supercharger");
  });
  it("falls back to DC, AC, then unknown", () => {
    expect(chargeKind({ charger_type: "CCS", is_dc: true })).toBe("dc");
    expect(chargeKind({ charger_type: null, is_dc: false })).toBe("ac");
    expect(chargeKind({ charger_type: null, is_dc: null })).toBe("unknown");
  });
});