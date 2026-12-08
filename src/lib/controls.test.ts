import { describe, expect, it } from "vitest";
import type { Controls } from "../api/client.js";
import { controls } from "../test/fixtures.js";
import { CONTROLS, freshness, type ControlId } from "./controls.js";

const control = (id: ControlId) => {
  const found = CONTROLS.find((c) => c.id === id);
  if (found === undefined) throw new Error(id);
  return found;
};

const withAges = (ages: Partial<Controls["age_s"]>): Controls => ({ ...controls, age_s: { ...controls.age_s, ...ages } });

describe("how fresh the state of a control is", () => {
  it("is fresh while the car confirmed it recently", () => {
    expect(freshness(control("climate"), withAges({ climate_on: 120 }))).toEqual({ kind: "fresh" });
  });

  it("is stale past 5 minutes for climate and locks, with the age in minutes", () => {
    expect(freshness(control("climate"), withAges({ climate_on: 301 }))).toEqual({ kind: "stale", seconds: 301 });
    expect(freshness(control("lock"), withAges({ locked: 720 }))).toEqual({ kind: "stale", seconds: 720 });
  });

  it("gives the other states more time", () => {
    expect(freshness(control("sentry"), withAges({ sentry: 600 }))).toEqual({ kind: "fresh" });
    expect(freshness(control("sentry"), withAges({ sentry: 1000 }))).toEqual({ kind: "stale", seconds: 1000 });
    expect(freshness(control("windows"), withAges({ windows_open: 1000 }))).toEqual({ kind: "stale", seconds: 1000 });
  });

  it("says unconfirmed when the car never reported a value the page shows", () => {
    expect(freshness(control("climate"), withAges({ climate_on: null }))).toEqual({ kind: "unconfirmed" });
  });

  it("has nothing to say for controls without a state, or an unknown state", () => {
    expect(freshness(control("honk"), controls)).toBeNull();
    expect(freshness(control("temperature"), controls)).toBeNull();
    expect(freshness(control("climate"), { ...controls, climate_on: null, age_s: { ...controls.age_s, climate_on: null } })).toBeNull();
  });

  it("waits for the car after a command until a newer reading arrives", () => {
    const now = 1_000_000;
    const sentAt = now - 20_000;
    // Last reading 10 minutes old: older than the command.
    expect(freshness(control("climate"), withAges({ climate_on: 600 }), sentAt, now)).toEqual({ kind: "waiting" });
    expect(freshness(control("climate"), withAges({ climate_on: null }), sentAt, now)).toEqual({ kind: "waiting" });
    // Read 5 s ago, after the command: confirmed.
    expect(freshness(control("climate"), withAges({ climate_on: 5 }), sentAt, now)).toEqual({ kind: "fresh" });
    // After 90 s without a reading, back to the plain rule.
    expect(freshness(control("climate"), withAges({ climate_on: 600 }), now - 120_000, now)).toEqual({ kind: "stale", seconds: 600 });
  });
});
