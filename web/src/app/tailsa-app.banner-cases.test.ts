import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi, type Api } from "../api/client.js";
import {
  chargeDetail, chargeRow, chargeTotals, controls, driveDetail, driveRow, driveTotals, fakeApi, info, quality, session, security, settings, summary,
} from "../test/fixtures.js";
import { CONNECTION_ERROR_GRACE_MS, link } from "./link.js";
import type { ConnectionStatus } from "./live.js";
import { TailsaApp } from "./tailsa-app.js";
import "../screens/screen-overview.js";

const GRACE = CONNECTION_ERROR_GRACE_MS;
const BASE = "http://tailsa.test";

/** The server behind the real API client: answers, or fails the way a network, a gateway or a hang does. */
const state = { down: null as null | "network" | 502 | 503 | 504 | "hang", calls: 0 };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const fetchImpl = (input: RequestInfo | URL): Promise<Response> => {
  const request = input instanceof Request ? input : new Request(String(input), { method: "GET" });
  const path = new URL(request.url, BASE).pathname;
  state.calls += 1;
  if (path === "/api/v1/setup") return Promise.resolve(json({}, 404));
  if (state.down === "network") return Promise.reject(new TypeError("Failed to fetch"));
  if (state.down === "hang") return new Promise<Response>(() => undefined);
  if (typeof state.down === "number") return Promise.resolve(json({ error: "gateway" }, state.down));
  if (path === "/api/v1/session") return Promise.resolve(json(session));
  if (path === "/api/v1/info") return Promise.resolve(json(info));
  if (path === "/api/v1/me") return Promise.resolve(json({ username: "demo", admin: false, sudo: false, last_vehicle: 1, csrf: "csrf-test" }));
  if (path === "/api/v1/vehicles") return Promise.resolve(json([{ id: 1, vin: "TESTVIN0000000001", name: "Voiture A", car_render: false }]));
  const summaryMatch = /^\/api\/v1\/vehicles\/(\d+)\/summary$/.exec(path);
  if (summaryMatch) return Promise.resolve(json(summary(Number(summaryMatch[1]))));
  const drive = /^\/api\/v1\/(?:vehicles\/\d+\/)?drives\/(\d+)$/.exec(path);
  if (drive) return Promise.resolve(json(driveDetail));
  const charge = /^\/api\/v1\/(?:vehicles\/\d+\/)?charges\/(\d+)$/.exec(path);
  if (charge) return Promise.resolve(json(chargeDetail));
  if (/^\/api\/v1\/(?:vehicles\/\d+\/)?drives$/.test(path)) return Promise.resolve(json({ items: [driveRow], totals: driveTotals, next: null }));
  if (/^\/api\/v1\/(?:vehicles\/\d+\/)?charges$/.test(path)) return Promise.resolve(json({ items: [chargeRow], totals: chargeTotals, next: null }));
  if (path.endsWith("/stats/series")) return Promise.resolve(json({ period: "month", buckets: [] }));
  if (path.endsWith("/stats/temperature")) return Promise.resolve(json([]));
  if (path.endsWith("/quality")) return Promise.resolve(json(quality));
  if (path.endsWith("/controls")) return Promise.resolve(json(controls));
  if (path === "/api/v1/security") return Promise.resolve(json(security));
  if (path === "/api/v1/settings") return Promise.resolve(json(settings));
  if (path.endsWith("/location")) return Promise.resolve(json({ latitude: null, longitude: null, heading_deg: null, place: null, address: null, updated_at: null }));
  // Anything else: an empty answer is fine, only reachability matters here.
  return Promise.resolve(json({}));
};

interface App {
  el: TailsaApp;
  socket: (status: ConnectionStatus) => void;
  change: (vehicle: number | null) => void;
}

function open(api: Api, path = "/v/1"): App {
  history.replaceState(null, "", path);
  const el = document.createElement("tailsa-app");
  let socket: (status: ConnectionStatus) => void = () => undefined;
  let change: (vehicle: number | null) => void = () => undefined;
  el.liveFeed = (onChange, onStatus) => ({
    start() {
      change = onChange;
      if (onStatus !== undefined) socket = onStatus;
    },
    stop() {
      return undefined;
    },
    reconnect: () => undefined,
  });
  el.cache = null;
  el.api = api;
  document.body.append(el);
  return { el, socket: (s) => { socket(s); }, change: (v) => { change(v); } };
}

async function flush(el: TailsaApp, ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 10; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
    const screen = el.shadowRoot?.querySelector<HTMLElement & { updateComplete: Promise<boolean> }>("main > :not(.flash):not(.back)");
    if (screen !== null && screen !== undefined) await screen.updateComplete;
  }
}

const banner = (el: TailsaApp) => el.shadowRoot?.querySelector<HTMLElement>(".link-banner") ?? null;
const bannerText = (el: TailsaApp) => banner(el)?.textContent.replace(/\s+/g, " ").trim();

async function connected(path = "/v/1"): Promise<App> {
  const app = open(createApi({ fetch: fetchImpl, baseUrl: BASE }), path);
  await flush(app.el);
  app.socket("online");
  await flush(app.el);
  expect(banner(app.el)).toBeNull();
  return app;
}

beforeEach(() => {
  vi.useFakeTimers();
  state.down = null;
});

afterEach(() => {
  link.end();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const failures = ["network", 502, 503, 504, "hang"] as const;

describe("banner when a background re-read fails while the socket still says it is open", () => {
  for (const failure of failures) {
    it(`shows « reconnecting », then the red error after the timeout (${String(failure)})`, async () => {
      const app = await connected();
      state.down = failure;
      app.change(1);
      // A request that never answers is only known to have failed once the heartbeat probe gives up.
      await flush(app.el, failure === "hang" ? 45_000 : 1_000);
      expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
      await flush(app.el, GRACE + 1);
      expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
      expect(banner(app.el)?.classList.contains("failed")).toBe(true);
    });
  }

  it("removes the old « automatic update failed » notice from the screen", async () => {
    const app = await connected();
    state.down = "network";
    app.change(1);
    await flush(app.el, 1_000);
    const screen = app.el.shadowRoot?.querySelector("screen-overview");
    expect(screen?.shadowRoot?.textContent).not.toContain("mise à jour automatique");
  });

  it("goes away when a later read reaches the server again", async () => {
    const app = await connected();
    state.down = "network";
    app.change(1);
    await flush(app.el, 1_000);
    expect(banner(app.el)).not.toBeNull();
    state.down = null;
    app.change(1);
    await flush(app.el, 1_000);
    expect(banner(app.el)).toBeNull();
  });
});

const screens: [string, string][] = [
  ["overview", "/v/1"],
  ["trips list", "/v/1/drives"],
  ["charges list", "/v/1/charges"],
  ["stats", "/v/1/stats"],
  ["controls", "/v/1/controls"],
  ["location", "/v/1/location"],
  ["tyres", "/v/1/tyres"],
  ["settings", "/settings"],
  ["profile", "/profile"],
];

describe("banner on a page that does not re-read by itself", () => {
  for (const [name, path] of [["trip detail", "/v/1/drives/5"], ["charge detail", "/v/1/charges/5"]] as const) {
    it(`shows on the ${name} through the periodic check of the server`, async () => {
      const app = await connected(path);
      state.down = "network";
      app.change(null);
      await flush(app.el, 1_000);
      expect(banner(app.el)).toBeNull();
      await flush(app.el, 31_000);
      expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
      await flush(app.el, GRACE + 1);
      expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
    });
  }
});

describe("banner on every screen", () => {
  for (const [name, path] of screens) {
    it(`shows on the ${name} when the re-read fails`, async () => {
      const app = await connected(path);
      state.down = "network";
      app.change(null);
      await flush(app.el, 1_000);
      expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
      await flush(app.el, GRACE + 1);
      expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
    });
  }
});

describe("banner in the other problem cases", () => {
  it("shows when the socket drops mid-session and the server does not answer", async () => {
    const app = await connected();
    state.down = "network";
    app.socket("reconnecting");
    await flush(app.el);
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
    await flush(app.el, GRACE + 1);
    expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
  });

  it("shows when the app comes back to the foreground with the server down", async () => {
    const app = await connected();
    state.down = "network";
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(app.el, 100);
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
    await flush(app.el, GRACE + 1);
    expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
  });

  it("shows when a pull-to-refresh cannot reach the server", async () => {
    const app = await connected();
    state.down = "network";
    const overview = app.el.shadowRoot?.querySelector<HTMLElement>("screen-overview");
    if (overview === null || overview === undefined) throw new Error("no overview");
    const touch = (type: string, y: number) =>
      overview.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ clientY: y }] }));
    touch("touchstart", 0);
    touch("touchmove", 100);
    touch("touchend", 100);
    await flush(app.el, 100);
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
    await flush(app.el, GRACE + 1);
    expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
  });

  it("shows when the device is offline, right away", async () => {
    const app = await connected();
    const spy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));
    await flush(app.el);
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
    await flush(app.el, GRACE + 1);
    expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
    spy.mockRestore();
  });
});

describe("fake API sanity", () => {
  it("keeps the fixture API usable", () => {
    expect(fakeApi()).toBeDefined();
  });
});
