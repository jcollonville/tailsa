import { describe, expect, it } from "vitest";
import { patchLocation, patchSummary } from "./live-patch.js";
import { summary } from "../test/fixtures.js";

describe("a pushed message shown without waiting for a re-read", () => {
  const car = summary(1);

  it("maps the pushed readings to the summary fields the screens print", () => {
    const next = patchSummary(car, {
      battery_level: 71.4,
      rated_range_km: 250.5,
      charge_limit_soc: 90,
      speed_kmh: 63,
      charger_power_kw: 11.2,
      charge_energy_added_kwh: 4.5,
      time_to_full_charge_h: 0.5,
      is_dc: true,
      inside_temp_c: 21,
      outside_temp_c: 7.5,
      odometer_km: 21400.3,
      software_version: "2026.40.1",
    });
    expect(next.battery_pct).toBe(71.4);
    expect(next.range_km).toBe(250.5);
    expect(next.limit_pct).toBe(90);
    expect(next.live).toMatchObject({
      speed_kmh: 63,
      charger_power_kw: 11.2,
      charge_energy_added_kwh: 4.5,
      time_to_full_s: 1800,
      is_dc: true,
      inside_temp_c: 21,
      outside_temp_c: 7.5,
      odometer_km: 21400.3,
      software_version: "2026.40.1",
    });
  });

  it("does not mutate what is shown, and returns it as is when nothing it knows is pushed", () => {
    const next = patchSummary(car, { speed_kmh: 10 });
    expect(next).not.toBe(car);
    expect(next.live).not.toBe(car.live);
    expect(car.live.speed_kmh).toBeUndefined();
    expect(patchSummary(car, { vin: "x", activity: "driving", name: "y" })).toBe(car);
  });

  it("falls back to the estimated range, as the server does", () => {
    expect(patchSummary(car, { est_range_km: 200 }).range_km).toBe(200);
    expect(patchSummary(car, { rated_range_km: 250, est_range_km: 200 }).range_km).toBe(250);
  });

  it("shows no energy or time to full without a positive value, like the summary", () => {
    const charging = patchSummary(car, { charge_energy_added_kwh: 4.5, time_to_full_charge_h: 0.5 });
    const done = patchSummary(charging, { charge_energy_added_kwh: 0, time_to_full_charge_h: 0 });
    expect(done.live.charge_energy_added_kwh).toBeNull();
    expect(done.live.time_to_full_s).toBeNull();
  });

  it("ignores values of the wrong type", () => {
    const next = patchSummary(car, { battery_level: "80", speed_kmh: Number.NaN, is_dc: "yes" });
    expect(next).toBe(car);
  });

  it("moves the position, heading and speed of the location", () => {
    const where = { latitude: 1, longitude: 2, heading_deg: 10, speed_kmh: 0 };
    const next = patchLocation(where, { latitude: 1.0001, longitude: 2.0002, heading_deg: 95, speed_kmh: 40, vin: "x" });
    expect(next).toMatchObject({ latitude: 1.0001, longitude: 2.0002, heading_deg: 95, speed_kmh: 40 });
    expect(patchLocation(where, { battery_level: 50 })).toBe(where);
  });
});
