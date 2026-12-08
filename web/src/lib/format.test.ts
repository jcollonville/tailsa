import { describe, expect, it } from "vitest";
import { NNBSP, ago, dayLabel, duration, fmt, number, ofTheDay, place } from "./format.js";

// Ported from tesla-rs ui/test/format.test.js: the same output as the console.
describe("format (French, as the console)", () => {
  it("formats numbers", () => {
    expect(number(1234.56, 1)).toBe(`1${NNBSP}234,6`);
    expect(number(-3, 0)).toBe("−3");
    expect(number(-0.01, 0)).toBe("0");
    expect(fmt.distance(12.34)).toBe(`12,3${NNBSP}km`);
    expect(fmt.distance(312.4)).toBe(`312${NNBSP}km`);
    expect(fmt.distance(null)).toBe("—");
    expect(fmt.energy(2.24)).toBe(`2,2${NNBSP}kWh`);
    expect(fmt.money(3.5)).toBe(`3,50${NNBSP}€`);
  });

  it("reads durations naturally", () => {
    expect(duration(42)).toBe(`42${NNBSP}s`);
    expect(duration(35 * 60)).toBe(`35${NNBSP}min`);
    expect(duration(3900)).toBe(`1${NNBSP}h${NNBSP}05`);
    expect(duration(null)).toBe("—");
  });

  it("labels days relatively then in full", () => {
    const today = "2026-11-18T12:00:00Z";
    expect(dayLabel(today, "UTC", today)).toBe("Aujourd'hui");
    expect(dayLabel("2026-11-17T12:00:00Z", "UTC", today)).toBe("Hier");
    expect(dayLabel("2026-11-16T12:00:00Z", "UTC", today)).toBe("Lundi 16 novembre");
    expect(dayLabel("2025-02-01T12:00:00Z", "UTC", today)).toBe("Samedi 1 février 2025");
    expect(ofTheDay(today, "UTC", today)).toBe("d'aujourd'hui");
    expect(ofTheDay("2026-11-17T12:00:00Z", "UTC", today)).toBe("d'hier");
    expect(ofTheDay("2026-11-16T12:00:00Z", "UTC", today)).toBe("du lundi 16 novembre");
  });

  it("says how long ago", () => {
    const now = "2026-11-18T12:00:00Z";
    expect(ago("2026-11-18T11:59:50Z", now)).toBe("à l'instant");
    expect(ago("2026-11-18T11:50:00Z", now)).toBe(`il y a 10${NNBSP}min`);
    expect(ago(null, now)).toBe("jamais");
  });

  it("titles places with the street and keeps the house number in the detail", () => {
    expect(place("12, rue Example, Localité")).toEqual({ name: "rue Example", detail: "12 rue Example, Localité" });
    expect(place("12 bis, rue Example")).toEqual({ name: "rue Example", detail: "12 bis rue Example" });
    expect(place("rue Example, Localité")).toEqual({ name: "rue Example", detail: "Localité" });
    expect(place("12")).toEqual({ name: "12", detail: null });
    expect(place("12, Localité")).toEqual({ name: "Localité", detail: "12 Localité" });
    expect(place("Café Example, 12, rue Example, Localité")).toEqual({
      name: "Café Example",
      detail: "12 rue Example, Localité",
    });
    expect(place("12, rue Example, Localité", "Maison")).toEqual({ name: "Maison", detail: "12 rue Example, Localité" });
    expect(place(null, null)).toBeNull();
  });
});
