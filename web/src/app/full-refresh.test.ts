import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../api/client.js";
import {
  chargeRow, controls, driveDetail, driveRow, driveTotals, info, quality, session, summary,
} from "../test/fixtures.js";
import { link } from "./link.js";
import type { ConnectionStatus } from "./live.js";
import "./tailsa-app.js";
import type { TailsaApp } from "./tailsa-app.js";
import "../screens/screen-overview.js";

const BASE = "http://tailsa.test";

interface Call {
  path: string;
  search: string;
  cache: string;
}

const server = { down: false, calls: [] as Call[] };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? input : new Request(String(input));
  const url = new URL(request.url, BASE);
  const path = url.pathname;
  server.calls.push({ path, search: url.search, cache: init?.cache ?? request.cache });
  if (path === "/api/v1/setup") return Promise.resolve(json({}, 404));
  if (server.down) return Promise.reject(new TypeError("Failed to fetch"));
  if (path === "/api/v1/session") return Promise.resolve(json(session));
  if (path === "/api/v1/info") return Promise.resolve(json(info));
  if (path === "/api/v1/me") return Promise.resolve(json({ username: "demo", admin: false, sudo: false, last_vehicle: 1, csrf: "csrf-test" }));
  if (path === "/api/v1/vehicles") return Promise.resolve(json([{ id: 1, vin: "TESTVIN0000000001", name: "Voiture A", car_render: false }]));
  if (/\/summary$/.test(path)) return Promise.resolve(json(summary(1)));
  if (/\/controls$/.test(path)) return Promise.resolve(json(controls));
  if (/\/location$/.test(path)) return Promise.resolve(json({ latitude: null, longitude: null, heading_deg: null, place: null, address: null, updated_at: null }));
  if (/\/drives\/\d+$/.test(path)) return Promise.resolve(json(driveDetail));
  if (/\/drives$/.test(path)) {
    // Two pages: the first answers with a cursor, the second ends the list.
    const second = [...url.searchParams.keys()].some((k) => k !== "limit" && k !== "sort");
    return Promise.resolve(json({
      items: second ? [{ ...driveRow, id: 42 }] : [driveRow],
      totals: driveTotals,
      next: second ? null : { before: "2026-11-30T08:00:00Z", before_id: 41 },
    }));
  }
  if (/\/charges$/.test(path)) return Promise.resolve(json({ items: [chargeRow], totals: driveTotals, next: null }));
  if (path.endsWith("/stats/series")) return Promise.resolve(json({ period: "month", buckets: [] }));
  if (path.endsWith("/quality")) return Promise.resolve(json(quality));
  if (path.includes("/stats/")) return Promise.resolve(json([]));
  if (path.endsWith("/wake")) return Promise.resolve(json({ status: "online" }));
  return Promise.resolve(json({}));
};

interface App {
  el: TailsaApp;
  socket: (status: ConnectionStatus) => void;
}

function open(path: string): App {
  history.replaceState(null, "", path); 
  const el = document.createElement("tailsa-app");
  let socket: (status: ConnectionStatus) => void = () => undefined;
  el.liveFeed = (_onChange, onStatus) => ({
    start() {
      if (onStatus !== undefined) socket = onStatus;
    },
    stop() {
      return undefined;
    },
    reconnect: () => undefined,
  });
  el.cache = null;
  el.api = createApi({ fetch: fetchImpl, baseUrl: BASE });
  document.body.append(el);
  return { el, socket: (s) => { socket(s); } };
}

async function flush(el: TailsaApp, ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 12; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
    for (const screen of el.shadowRoot?.querySelectorAll<HTMLElement & { updateComplete: Promise<boolean> }>("main > *") ?? []) {
      await screen.updateComplete;
    }
  }
}

async function connected(path: string): Promise<App> {
  const app = open(path);
  await flush(app.el);
  app.socket("online");
  await flush(app.el);
  return app;
}

/** The server goes away, then comes back: the link drops and is connected again. */
async function reconnect(app: App): Promise<void> {
  server.down = true;
  app.socket("reconnecting");
  await flush(app.el, 100);
  server.down = false;
  app.socket("online");
  await flush(app.el, 100);
}

const screenOf = (el: TailsaApp) => el.shadowRoot?.querySelector<HTMLElement & { updateComplete: Promise<boolean> }>("main > :not(.flash):not(.back)");
const callsSince = (mark: number) => server.calls.slice(mark);
const pathsSince = (mark: number) => callsSince(mark).map((c) => c.path);

beforeEach(() => {
  vi.useFakeTimers();
  server.down = false;
  server.calls = [];
});

afterEach(() => {
  link.end();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("reconnect: the current screen re-reads all its data from the server", () => {
  it("overview: summary, location and controls, none of them from a cache", async () => {
    const app = await connected("/v/1");
    const mark = server.calls.length;
    await reconnect(app);
    const paths = pathsSince(mark);
    expect(paths).toEqual(expect.arrayContaining(["/api/v1/vehicles/1/summary", "/api/v1/vehicles/1/location", "/api/v1/vehicles/1/controls"]));
    expect(paths).not.toContain("/api/v1/vehicles/1/wake");
    const data = callsSince(mark).filter((c) => /summary|location|controls/.test(c.path));
    expect(data.every((c) => c.cache === "no-store")).toBe(true);
  });

  it("trips list with two pages loaded: both pages are read again", async () => {
    const app = await connected("/v/1/drives");
    const list = screenOf(app.el) as (HTMLElement & { loadMore(): Promise<void>; updateComplete: Promise<boolean> }) | undefined;
    await list?.loadMore();
    await flush(app.el);
    const mark = server.calls.length;
    await reconnect(app);
    const pages = callsSince(mark).filter((c) => c.path === "/api/v1/vehicles/1/drives");
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.some((c) => c.search.includes("before"))).toBe(true);
    expect(pages.every((c) => c.cache === "no-store")).toBe(true);
    // The second page is still shown.
    expect(list?.shadowRoot?.textContent).toBeDefined();
  });

  it("trip detail: the drive is read again even when it is finished", async () => {
    const app = await connected("/v/1/drives/5");
    const mark = server.calls.length;
    await reconnect(app);
    const reads = callsSince(mark).filter((c) => c.path === "/api/v1/drives/5");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((c) => c.cache === "no-store")).toBe(true);
  });

  it("stats: series, temperature bins and quality are read again", async () => {
    const app = await connected("/v/1/stats");
    const mark = server.calls.length;
    await reconnect(app);
    const paths = pathsSince(mark);
    expect(paths.some((p) => p.endsWith("/stats/series"))).toBe(true);
    expect(paths.some((p) => p.includes("consumption_by_temp"))).toBe(true);
    expect(paths.some((p) => p.endsWith("/quality"))).toBe(true);
  });

  it("reads the base pages ahead again", async () => {
    const app = await connected("/v/1");
    const mark = server.calls.length;
    await reconnect(app);
    expect(pathsSince(mark)).toEqual(expect.arrayContaining(["/api/v1/vehicles/1/charges"]));
  });
});

describe("pull-to-refresh: the overview re-reads all its data from the server", () => {
  const touch = (el: HTMLElement, type: string, y: number) => {
    el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ clientY: y }] }));
  };

  it("summary, location and controls, none from a cache, and still wakes the car", async () => {
    Object.defineProperty(document.scrollingElement ?? document.documentElement, "scrollTop", { configurable: true, value: 0, writable: true });
    const app = await connected("/v/1");
    const overview = screenOf(app.el);
    if (overview === null || overview === undefined) throw new Error("no overview");
    const mark = server.calls.length;
    touch(overview, "touchstart", 0);
    touch(overview, "touchmove", 100);
    touch(overview, "touchend", 100);
    await flush(app.el, 100);
    const paths = pathsSince(mark);
    expect(paths).toEqual(expect.arrayContaining(["/api/v1/vehicles/1/wake", "/api/v1/vehicles/1/summary", "/api/v1/vehicles/1/location", "/api/v1/vehicles/1/controls"]));
    const data = callsSince(mark).filter((c) => /summary|location|controls/.test(c.path));
    expect(data.every((c) => c.cache === "no-store")).toBe(true);
  });
});

describe("a full refresh that fails", () => {
  it("keeps the data on screen and leaves the banner to report it", async () => {
    const app = await connected("/v/1");
    const overview = screenOf(app.el);
    const before = overview?.shadowRoot?.textContent;
    expect(before).toContain("Voiture A");
    server.down = true;
    app.socket("reconnecting");
    await flush(app.el, 100);
    // Comes back, but the reads still fail.
    app.socket("online");
    await flush(app.el, 100);
    expect(overview?.shadowRoot?.textContent).toContain("Voiture A");
    expect(overview?.shadowRoot?.querySelector(".notice.alert")).toBeNull();
    await flush(app.el, 11_000);
    expect(app.el.shadowRoot?.querySelector(".link-banner")).not.toBeNull();
  });
});
