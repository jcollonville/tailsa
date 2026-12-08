import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveFeed, signature, type SocketLike } from "./live.js";

class FakeSocket implements SocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.(new Event("open"));
  }
  send(data: unknown) {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(data) }));
  }
  drop() {
    this.onclose?.(new CloseEvent("close"));
  }
}

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing fake socket");
  return value;
}

describe("live feed", () => {
  let sockets: FakeSocket[];
  let changes: (number | null)[];
  let feed: LiveFeed;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    changes = [];
    feed = new LiveFeed({
      url: "ws://test/api/v1/ws",
      openSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onChange: (vehicle) => changes.push(vehicle),
      pollMs: 60_000,
      throttleMs: 10_000,
      hidden: () => false,
    });
  });

  afterEach(() => {
    feed.stop();
    vi.useRealTimers();
  });

  it("ignores the connect snapshot and signals real changes only", () => {
    feed.start();
    const socket = present(sockets[0]);
    socket.open();
    socket.send({ type: "state", vehicle_id: 1, activity: "asleep", battery_level: 80.4 });
    expect(changes).toEqual([]);
    socket.send({ type: "state", vehicle_id: 1, activity: "asleep", battery_level: 80.2 });
    expect(changes).toEqual([]);
    socket.send({ type: "state", vehicle_id: 1, activity: "driving", battery_level: 80.2 });
    expect(changes).toEqual([1]);
    expect(feed.mode).toBe("socket");
  });

  it("signals when the climate, doors or sentry switch, keeping values a message omits", () => {
    feed.start();
    const socket = present(sockets[0]);
    socket.open();
    socket.send({ type: "state", vehicle_id: 1, activity: "online", battery_level: 70, climate_on: false });
    socket.send({ type: "state", vehicle_id: 1, activity: "online", battery_level: 70 });
    socket.send({ type: "state", vehicle_id: 1, activity: "online", battery_level: 70, climate_on: false });
    expect(changes).toEqual([]);
    socket.send({ type: "state", vehicle_id: 1, activity: "online", battery_level: 70, climate_on: true });
    expect(changes).toEqual([1]);
  });

  it("throttles bursts to one trailing signal", () => {
    feed.start();
    const socket = present(sockets[0]);
    socket.open();
    socket.send({ vehicle_id: 2, activity: "driving", odometer_km: 100.2 });
    for (let km = 101; km < 106; km += 1) socket.send({ vehicle_id: 2, activity: "driving", odometer_km: km });
    expect(changes).toEqual([2]);
    vi.advanceTimersByTime(10_000);
    expect(changes).toEqual([2, 2]);
  });

  it("polls when the socket drops, then reconnects", () => {
    feed.start();
    expect(feed.status).toBe("reconnecting");
    present(sockets[0]).open();
    expect(feed.status).toBe("online");
    present(sockets[0]).drop();
    expect(feed.mode).toBe("polling");
    expect(feed.status).toBe("reconnecting");
    vi.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(2);
    present(sockets[1]).drop();
    vi.advanceTimersByTime(60_000);
    expect(changes).toEqual([null]);
    present(sockets.at(-1)).open();
    expect(feed.mode).toBe("socket");
    expect(feed.status).toBe("online");
    vi.advanceTimersByTime(120_000);
    // Polling stopped: one re-read for the reconnect, then the 45 s re-reads of an open socket.
    expect(changes).toEqual([null, null, null, null]);
  });

  it("reports status changes and reconnects on demand", () => {
    const statuses: string[] = [];
    feed.stop();
    feed = new LiveFeed({
      url: "ws://test/api/v1/ws",
      openSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onChange: (vehicle) => changes.push(vehicle),
      onStatus: (status) => statuses.push(status),
      pollMs: 60_000,
      throttleMs: 10_000,
      hidden: () => false,
    });
    feed.start();
    expect(statuses).toEqual(["reconnecting"]);
    present(sockets[0]).open();
    expect(statuses).toEqual(["reconnecting", "online"]);
    feed.reconnect();
    expect(statuses.at(-1)).toBe("reconnecting");
    present(sockets.at(-1)).open();
    expect(statuses.at(-1)).toBe("online");
  });

  it("does not poll a hidden page", () => {
    feed.stop();
    feed = new LiveFeed({
      openSocket: () => {
        throw new Error("blocked");
      },
      onChange: (vehicle) => changes.push(vehicle),
      hidden: () => true,
      url: "ws://test",
    });
    feed.start();
    vi.advanceTimersByTime(180_000);
    expect(changes).toEqual([]);
    expect(feed.mode).toBe("polling");
  });

  it("reads only well-formed messages", () => {
    expect(signature(null)).toBeNull();
    expect(signature({ vehicle_id: "1" })).toBeNull();
    expect(signature({ vehicle_id: 3, activity: "online", battery_level: 55.9, odometer_km: 1234.5 })).toEqual({
      vehicle: 3,
      key: "online|55|1234",
      controls: {},
    });
    expect(signature({ vehicle_id: 3, climate_on: true, locked: false })?.controls).toEqual({ climate_on: "true", locked: "false" });
  });
});
