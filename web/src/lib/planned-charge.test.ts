import { describe, expect, it } from "vitest";
import { plannedChargeLabel } from "./planned-charge.js";

const PARIS = "Europe/Paris";
// Friday 11 Dec 2026, 06:40 Paris.
const NOW = "2026-12-11T05:40:00Z";

describe("planned charge: day and time", () => {
  it("says « aujourd'hui » for a start later the same day", () => {
    const label = plannedChargeLabel("2026-12-11T22:00:00+01:00", PARIS, NOW, "fr-FR");
    expect(label?.text).toBe("Prévue aujourd'hui à 22:00");
  });

  it("says « demain » for the next day, including across midnight", () => {
    expect(plannedChargeLabel("2026-12-12T02:00:00+01:00", PARIS, NOW, "fr-FR")?.text).toBe("Prévue demain à 02:00");
    // 23:50 Friday Paris: 00:30 is tomorrow, 23:55 is still today.
    const late = "2026-12-11T22:50:00Z";
    expect(plannedChargeLabel("2026-12-12T00:30:00+01:00", PARIS, late, "fr-FR")?.text).toBe("Prévue demain à 00:30");
    expect(plannedChargeLabel("2026-12-11T23:55:00+01:00", PARIS, late, "fr-FR")?.text).toBe("Prévue aujourd'hui à 23:55");
  });

  it("names the abbreviated weekday from 2 to 6 days away", () => {
    expect(plannedChargeLabel("2026-12-14T02:00:00+01:00", PARIS, NOW, "fr-FR")?.text).toBe("Prévue lun. à 02:00");
    expect(plannedChargeLabel("2026-12-17T02:00:00+01:00", PARIS, NOW, "fr-FR")?.text).toBe("Prévue jeu. à 02:00");
  });

  it("gives the short date from 7 days away", () => {
    const text = plannedChargeLabel("2026-12-18T02:00:00+01:00", PARIS, NOW, "fr-FR")?.text ?? "";
    expect(text).toMatch(/^Prévue 18\/12\/2026 à 02:00$/);
  });

  it("counts calendar days across the DST change, not 24-hour spans", () => {
    // DST ends Sunday 25 Oct 2026. Saturday 24th 23:30 (+02:00): Sunday 02:00 (+01:00) is
    // 1 h 30 later but « demain »; the following Saturday is 7 days away.
    const sat = "2026-10-24T21:30:00Z";
    expect(plannedChargeLabel("2026-10-25T02:00:00+02:00", PARIS, sat, "fr-FR")?.text).toBe("Prévue demain à 02:00");
    expect(plannedChargeLabel("2026-10-31T02:00:00+01:00", PARIS, sat, "fr-FR")?.text).toMatch(/^Prévue 31\/10\/2026 à 02:00$/);
    expect(plannedChargeLabel("2026-10-30T02:00:00+01:00", PARIS, sat, "fr-FR")?.text).toBe("Prévue ven. à 02:00");
    // DST starts Sunday 28 Mar 2027: Saturday 27th, Sunday 03:00 is tomorrow.
    const before = "2027-03-27T22:00:00Z";
    expect(plannedChargeLabel("2027-03-28T03:00:00+02:00", PARIS, before, "fr-FR")?.text).toBe("Prévue demain à 03:00");
  });

  it("reads the day in the car's timezone, not the browser's", () => {
    // 23:30 UTC Friday = 00:30 Saturday in Paris: 02:00 Paris Saturday is « aujourd'hui ».
    expect(plannedChargeLabel("2026-12-12T02:00:00+01:00", PARIS, "2026-12-11T23:30:00Z", "fr-FR")?.text).toBe(
      "Prévue aujourd'hui à 02:00",
    );
  });

  it("gives the full date for the title and the accessible name", () => {
    const full = plannedChargeLabel("2026-12-12T02:00:00+01:00", PARIS, NOW, "fr-FR")?.full ?? "";
    expect(full).toMatch(/samedi 12 décembre 2026/);
    expect(full).toMatch(/02:00/);
  });

  it("returns null for an invalid instant", () => {
    expect(plannedChargeLabel("nope", PARIS, NOW, "fr-FR")).toBeNull();
  });
});
