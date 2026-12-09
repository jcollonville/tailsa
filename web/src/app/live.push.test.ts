import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveFeed, type SocketLike } from "./live.js";

/**
 * A pushed message reaches the screen as it arrives (`onMessage`), and the re-read it also asks
 * for stays throttled, except for a change of activity or of a control state, which is re-read
 * within a second.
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

const base = { type: "state", vehicle_id: 1, activity: "driving", battery_level: 80.1, odometer_km: 1000.1, locked: true };

describe("pushed messages and the throttled re-read", () => {
  let socket: FakeSocket;
  let changes: (number | null)[];
  let pushed: [number, Record<string, unknown>][];
  let feed: LiveFeed;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
    socket = new FakeSocket();
    changes = [];
    pushed = [];
    feed = new LiveFeed({
      url: "ws://test/api/v1/ws",
      openSocket: () => socket,
      onChange: (vehicle) => changes.push(vehicle),
      onMessage: (vehicle, fields) => pushed.push([vehicle, fields]),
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

  it("hands every well-formed message to the screen at once, snapshot included", () => {
    socket.send({ ...base, speed_kmh: 50 });
    socket.send({ ...base, speed_kmh: 51 });
    socket.send({ nothing: true });
    expect(pushed.map(([vehicle, fields]) => [vehicle, fields.speed_kmh])).toEqual([
      [1, 50],
      [1, 51],
    ]);
  });

  it("keeps the re-read for a changing speed throttled", () => {
    socket.send({ ...base, speed_kmh: 50 });
    socket.send({ ...base, speed_kmh: 51 });
    expect(changes).toEqual([1]);
    vi.advanceTimersByTime(100);
    socket.send({ ...base, speed_kmh: 52 });
    vi.advanceTimersByTime(5_000);
    expect(changes).toEqual([1]);
    vi.advanceTimersByTime(5_000);
    expect(changes).toEqual([1, 1]);
  });

  it("re-reads within a second when the activity changes in the middle of a throttle window", () => {
    socket.send({ ...base, speed_kmh: 50 });
    socket.send({ ...base, speed_kmh: 51 });
    expect(changes).toEqual([1]);
    vi.advanceTimersByTime(100);
    socket.send({ ...base, speed_kmh: 52 });
    vi.advanceTimersByTime(100);
    socket.send({ ...base, activity: "online", speed_kmh: 0 });
    vi.advanceTimersByTime(1_000);
    expect(changes).toEqual([1, 1]);
  });

  it("re-reads within a second when a control state flips", () => {
    socket.send({ ...base, speed_kmh: 50 });
    socket.send({ ...base, speed_kmh: 51 });
    vi.advanceTimersByTime(100);
    socket.send({ ...base, speed_kmh: 51, locked: false });
    vi.advanceTimersByTime(1_000);
    expect(changes).toEqual([1, 1]);
  });
});
