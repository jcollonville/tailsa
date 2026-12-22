import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRemoteBuild, UiUpdateMonitor, UI_UPDATE_VISIBLE_MS } from "./ui-update.js";

const current = { version: "0.1.0", revision: "aaa", build: "aaa" };
const next = { version: "0.1.0", revision: "bbb", build: "bbb" };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("fetchRemoteBuild", () => {
  it("reads /version.json with no-store and never calls the API", async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      expect(_input).toBe("/version.json");
      expect(init?.cache).toBe("no-store");
      return Promise.resolve(
        new Response(JSON.stringify({ name: "tailsa-web", version: "0.1.0", revision: "bbb", api: 2, build: "bbb" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchRemoteBuild()).resolves.toEqual(next);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns null when the manifest cannot be read", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    await expect(fetchRemoteBuild()).resolves.toBeNull();
  });
});

describe("UiUpdateMonitor", () => {
  it("marks an update when version.json names another build", async () => {
    const seen: boolean[] = [];
    const monitor = new UiUpdateMonitor({
      current,
      fetchVersion: () => Promise.resolve(next),
      updateWorker: () => Promise.resolve(),
      hidden: () => false,
    });
    monitor.subscribe((available) => seen.push(available));
    await monitor.check("start");
    expect(monitor.available).toBe(true);
    expect(seen).toEqual([false, true]);
    monitor.stop();
  });

  it("stays quiet when the deployed build is the one running", async () => {
    const monitor = new UiUpdateMonitor({
      current,
      fetchVersion: () => Promise.resolve(current),
      updateWorker: () => Promise.resolve(),
    });
    await monitor.check("start");
    expect(monitor.available).toBe(false);
  });

  it("throttles visibility checks and polls on the interval", async () => {
    vi.useFakeTimers();
    let reads = 0;
    let now = 1_000;
    const monitor = new UiUpdateMonitor({
      current,
      fetchVersion: () => {
        reads += 1;
        return Promise.resolve(current);
      },
      updateWorker: () => Promise.resolve(),
      hidden: () => false,
      now: () => now,
      pollMs: 60_000,
      visibleMs: UI_UPDATE_VISIBLE_MS,
    });
    monitor.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(reads).toBe(1);
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    await Promise.resolve();
    expect(reads).toBe(1);
    now += UI_UPDATE_VISIBLE_MS;
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    await Promise.resolve();
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(3);
    monitor.stop();
  });

  it("does not treat a failed manifest read as a new version", async () => {
    const monitor = new UiUpdateMonitor({
      current,
      fetchVersion: () => Promise.resolve(null),
      updateWorker: () => Promise.resolve(),
    });
    await monitor.check("start");
    expect(monitor.available).toBe(false);
  });
});
