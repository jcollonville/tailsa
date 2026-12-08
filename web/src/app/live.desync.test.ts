import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveFeed, signature, type SocketLike } from "./live.js";

/**
 * Controls changed elsewhere (Tesla app, the car) must reach the screen: every control field is
 * in the signature, and the page re-reads now and then and after a reconnect.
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

const base = { type: "state", vehicle_id: 1, activity: "online", battery_level: 80.4, odometer_km: 1000.2 };

describe("controls state pushed by the server", () => {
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
      pollMs: 60_000,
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

  it.each([
    ["climate_on", true, false],
    ["locked", true, false],
    ["sentry_mode", true, false],
    ["charge_port_door_open", true, false],
    ["is_preconditioning", true, false],
    ["fd_window", 0, 2],
    ["rt", 0, 1],
    ["charging_state", "Charging", "Stopped"],
    ["charge_limit_soc", 80, 90],
  ])("the signature changes when %s changes", (field, before, after) => {
    const a = signature({ ...base, [field]: before });
    const b = signature({ ...base, [field]: after });
    expect(b?.controls[field]).not.toBe(a?.controls[field]);
  });

  it("refreshes the screen when the car's climate is switched off elsewhere", () => {
    socket.send({ ...base, climate_on: true });
    socket.send({ ...base, climate_on: false });
    expect(changes).toEqual([1]);
  });

  it("re-reads the state now and then even when the socket stays open and quiet", () => {
    socket.send(base);
    vi.advanceTimersByTime(60_000);
    expect(changes).toEqual([null]);
  });

  it("does not re-read a hidden page", () => {
    feed.stop();
    feed = new LiveFeed({ url: "ws://test", openSocket: () => socket, onChange: (v) => changes.push(v), hidden: () => true });
    feed.start();
    socket.open();
    vi.advanceTimersByTime(10 * 60_000);
    expect(changes).toEqual([]);
  });

  it("re-reads once the socket is back after a drop", () => {
    socket.onclose?.(new CloseEvent("close"));
    vi.advanceTimersByTime(5_000);
    socket.open();
    expect(changes).toContain(null);
  });
});
