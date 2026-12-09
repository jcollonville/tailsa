import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveFeed, signature, type SocketLike } from "./live.js";

/**
 * Every reading the screens show comes back from the server's summary, and the socket only says
 * "this car changed". A pushed field that the signature ignores never reaches the screen before
 * the periodic re-read. The pairs below differ at the precision the screens print (see
 * `fmt` in lib/format.ts); fake coordinates only.
 */
class FakeSocket implements SocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  close() {}
  open() {
    this.onopen?.(new Event("open"));
  }
  send(data: unknown) {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(data) }));
  }
}

const parked = { type: "state", vehicle_id: 1, activity: "online", battery_level: 80.1, odometer_km: 1000.1 };

/** [field, value on screen before, value on screen after]. */
const SHOWN: [string, unknown, unknown][] = [
  ["battery_level", 80.4, 80.6],
  ["odometer_km", 1000.4, 1000.6],
  ["speed_kmh", 50, 51],
  ["charger_power_kw", 10.0, 10.4],
  ["charge_energy_added_kwh", 5.0, 5.2],
  ["time_to_full_charge_h", 1.0, 0.9],
  ["rated_range_km", 301.2, 300.4],
  ["est_range_km", 301.2, 300.4],
  ["latitude", 1.0, 1.00005],
  ["longitude", 2.0, 2.00005],
  ["heading_deg", 10, 20],
  ["tpms_pressure_fl", 2.9, 2.8],
  ["tpms_pressure_fr", 2.9, 2.8],
  ["tpms_pressure_rl", 2.9, 2.8],
  ["tpms_pressure_rr", 2.9, 2.8],
  ["is_dc", false, true],
  ["software_version", "2026.8.1 aaaaaaa", "2026.8.2 bbbbbbb"],
  ["update_status", "available", "installing"],
  ["charge_status", "plugged", "charging"],
  ["data_source", "polling", "telemetry"],
  ["scheduled_charging_start_time", 60, 120],
  ["scheduled_charging_mode", "StartAt", "DepartBy"],
  ["scheduled_departure_time", 420, 480],
  ["off_peak_charging_enabled", true, false],
  ["off_peak_hours_end_time", 360, 420],
];

/** [field, before, after]: the same text on screen, so no refresh. */
const SAME: [string, unknown, unknown][] = [
  ["battery_level", 80.1, 80.4],
  ["speed_kmh", 50.1, 50.4],
  ["charger_power_kw", 10.01, 10.04],
  ["rated_range_km", 301.1, 301.4],
  ["latitude", 1.000001, 1.000004],
  ["heading_deg", 10.1, 10.4],
  ["tpms_pressure_fl", 2.901, 2.904],
  ["time_to_full_charge_h", 1.0, 1.005],
];

describe("every displayed pushed field is in the signature", () => {
  it.each(SHOWN)("%s", (field, before, after) => {
    const a = signature({ ...parked, [field]: before });
    const b = signature({ ...parked, [field]: after });
    expect(`${b?.key} ${JSON.stringify(b?.controls)}`).not.toBe(`${a?.key} ${JSON.stringify(a?.controls)}`);
  });

  it.each(SAME)("%s: a change below what is printed is not a change", (field, before, after) => {
    const a = signature({ ...parked, [field]: before });
    const b = signature({ ...parked, [field]: after });
    expect(`${b?.key} ${JSON.stringify(b?.controls)}`).toBe(`${a?.key} ${JSON.stringify(a?.controls)}`);
  });
});

describe("live feed with the displayed fields", () => {
  let socket: FakeSocket;
  let changes: (number | null)[];
  let feed: LiveFeed;

  beforeEach(() => {
    vi.useFakeTimers();
    socket = new FakeSocket();
    changes = [];
    feed = new LiveFeed({
      url: "ws://test/api/v1/ws",
      openSocket: () => socket,
      onChange: (vehicle) => changes.push(vehicle),
      throttleMs: 10_000,
      hidden: () => false,
    });
    feed.start();
    socket.open();
  });

  afterEach(() => {
    feed.stop();
    vi.useRealTimers();
  });

  it("refreshes when the car starts to move while the snapshot had no speed", () => {
    socket.send({ ...parked, speed_kmh: null });
    socket.send({ ...parked, speed_kmh: 30 });
    expect(changes).toEqual([1]);
  });

  it("refreshes on a new position while parked in the same state", () => {
    socket.send({ ...parked, latitude: 1.0, longitude: 2.0 });
    socket.send({ ...parked, latitude: 1.0001, longitude: 2.0001 });
    expect(changes).toEqual([1]);
  });

  it("keeps a speed that a later message omits", () => {
    socket.send({ ...parked, speed_kmh: 30 });
    socket.send(parked);
    socket.send({ ...parked, speed_kmh: 30 });
    expect(changes).toEqual([]);
  });
});
