import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LinkMonitor } from "./link.js";

const GRACE = 10_000;
const RESTORED = 2_000;

describe("LinkMonitor", () => {
  let link: LinkMonitor;
  beforeEach(() => {
    vi.useFakeTimers();
    link = new LinkMonitor({ graceMs: GRACE, restoredMs: RESTORED });
  });
  afterEach(() => {
    link.end();
    vi.useRealTimers();
  });

  it("is connected before the app starts watching, so a screen alone keeps its controls", () => {
    expect(link.phase).toBe("connected");
    expect(link.connected).toBe(true);
    link.report("rest", false);
    expect(link.phase).toBe("connected");
  });

  it("starts connecting when watching begins", () => {
    link.begin();
    expect(link.phase).toBe("connecting");
    expect(link.connected).toBe(false);
  });

  it("is connected as soon as the REST API answers", () => {
    link.begin();
    link.report("rest", true);
    expect(link.phase).toBe("connected");
    expect(link.restored).toBe(false);
  });

  it("is connected as soon as the socket opens, even before any REST answer", () => {
    link.begin();
    link.report("socket", true);
    expect(link.connected).toBe(true);
  });

  it("fails only after the grace timeout without a connection", () => {
    link.begin();
    link.report("rest", false);
    vi.advanceTimersByTime(GRACE - 1);
    expect(link.phase).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(link.phase).toBe("failed");
  });

  it("does not fail when the connection comes within the grace timeout", () => {
    link.begin();
    vi.advanceTimersByTime(GRACE - 1);
    link.report("socket", true);
    vi.advanceTimersByTime(GRACE * 2);
    expect(link.phase).toBe("connected");
  });

  it("stays failed while retries keep failing, and does not restart the timeout", () => {
    link.begin();
    vi.advanceTimersByTime(GRACE);
    link.report("rest", false);
    link.report("socket", false);
    expect(link.phase).toBe("failed");
  });

  it("recovers from a failure with a short restored state", () => {
    link.begin();
    vi.advanceTimersByTime(GRACE);
    link.report("rest", true);
    expect(link.phase).toBe("connected");
    expect(link.restored).toBe(true);
    vi.advanceTimersByTime(RESTORED);
    expect(link.restored).toBe(false);
  });

  it("goes back to connecting when the socket drops and REST is not known to work", () => {
    link.begin();
    link.report("socket", true);
    link.report("socket", false);
    expect(link.phase).toBe("connecting");
    vi.advanceTimersByTime(GRACE);
    expect(link.phase).toBe("failed");
  });

  it("stays connected when the socket drops but REST still answers", () => {
    link.begin();
    link.report("rest", true);
    link.report("socket", true);
    link.report("socket", false);
    expect(link.phase).toBe("connected");
  });

  it("leaves connected when REST fails while the socket is down", () => {
    link.begin();
    link.report("rest", true);
    link.report("rest", false);
    expect(link.phase).toBe("connecting");
  });

  it("leaves connected when REST fails even while the socket is open: the reads did not reach the server", () => {
    link.begin();
    link.report("socket", true);
    link.report("rest", false);
    expect(link.phase).toBe("connecting");
    vi.advanceTimersByTime(GRACE);
    expect(link.phase).toBe("failed");
  });

  it("does not let the socket opening again clear a REST failure; a REST answer does", () => {
    link.begin();
    link.report("rest", false);
    link.report("socket", true);
    expect(link.phase).toBe("connecting");
    link.report("rest", true);
    expect(link.phase).toBe("connected");
  });

  it("is connected when the socket is open and REST has not failed", () => {
    link.begin();
    link.report("socket", true);
    expect(link.phase).toBe("connected");
  });

  it("notifies subscribers on each change, not on repeats, until they unsubscribe", () => {
    const seen: string[] = [];
    const off = link.subscribe(() => seen.push(link.phase + (link.restored ? "+restored" : "")));
    link.begin();
    link.report("rest", false);
    link.report("rest", true);
    link.report("rest", true);
    expect(seen).toEqual(["connecting", "connected"]);
    off();
    link.report("rest", false);
    expect(seen).toEqual(["connecting", "connected"]);
  });

  it("keeps the restored state for its full time across later healthy reports", () => {
    link.begin();
    vi.advanceTimersByTime(GRACE);
    link.report("rest", true);
    vi.advanceTimersByTime(RESTORED - 1);
    link.report("rest", true);
    link.report("socket", true);
    expect(link.restored).toBe(true);
    vi.advanceTimersByTime(1);
    expect(link.restored).toBe(false);
  });

  it("does nothing when begun twice: the grace timeout is not restarted", () => {
    link.begin();
    vi.advanceTimersByTime(GRACE - 1);
    link.begin();
    vi.advanceTimersByTime(1);
    expect(link.phase).toBe("failed");
  });

  it("stops watching on end: connected again, no timer left", () => {
    link.begin();
    link.end();
    expect(link.phase).toBe("connected");
    vi.advanceTimersByTime(GRACE * 2);
    expect(link.phase).toBe("connected");
    expect(vi.getTimerCount()).toBe(0);
  });
});
