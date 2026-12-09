import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveFeed, signature, type SocketLike } from "./live.js";

/**
 * Cabin and outside temperatures change while the car is parked, where activity, battery percent
 * and odometer stay put. A pushed temperature must reach the screen as a change, not wait for the
 * periodic re-read.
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

const parked = { type: "state", vehicle_id: 1, activity: "online", battery_level: 80.4, odometer_km: 1000.2 };

describe("temperatures pushed by the server", () => {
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

  it.each(["inside_temp_c", "outside_temp_c"])("the signature changes when %s changes", (field) => {
    const before = signature({ ...parked, [field]: 18.5 });
    const after = signature({ ...parked, [field]: 19 });
    expect(after?.controls[field]).not.toBe(before?.controls[field]);
  });

  it.each(["inside_temp_c", "outside_temp_c"])("refreshes the screen when %s changes on a parked car", (field) => {
    socket.send({ ...parked, [field]: 18.5 });
    socket.send({ ...parked, [field]: 19 });
    expect(changes).toEqual([1]);
  });

  it("keeps the last temperature when a message omits it", () => {
    socket.send({ ...parked, inside_temp_c: 18.5 });
    socket.send(parked);
    socket.send({ ...parked, inside_temp_c: 18.5 });
    expect(changes).toEqual([]);
  });

  it("does not refresh for a change below the displayed 0.1 °C", () => {
    socket.send({ ...parked, outside_temp_c: 8.01 });
    socket.send({ ...parked, outside_temp_c: 8.04 });
    expect(changes).toEqual([]);
  });
});
