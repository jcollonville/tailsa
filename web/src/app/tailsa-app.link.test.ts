import type { CSSResult } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, AuthRequiredError, type Api } from "../api/client.js";
import { CacheStore, memoryBackend } from "../lib/cache-store.js";
import { fakeApi, info, me, session, summary, vehicles } from "../test/fixtures.js";
import { BOOT_KEY, READ_PREFIX, saveBoot } from "./cache.js";
import { CONNECTION_ERROR_GRACE_MS, link } from "./link.js";
import type { ConnectionStatus } from "./live.js";
import { TailsaApp } from "./tailsa-app.js";

const GRACE = CONNECTION_ERROR_GRACE_MS;
const NEVER = new Promise<never>(() => undefined);
const CACHED_NAME = "Voiture en cache";

interface App {
  el: TailsaApp;
  /** What the live feed reports (the socket opening, dropping). */
  socket: (status: ConnectionStatus) => void;
  /** What the live feed pushes for a car. */
  push: (vehicle: number, fields: Record<string, unknown>) => void;
  reconnect: ReturnType<typeof vi.fn>;
  feeds: () => number;
}

function open(api: Api, cache: CacheStore | null = null): App {
  history.replaceState(null, "", "/v/1");
  const el = document.createElement("tailsa-app");
  let socket: (status: ConnectionStatus) => void = () => undefined;
  let push: App["push"] = () => undefined;
  let feeds = 0;
  const reconnect = vi.fn();
  el.liveFeed = (_onChange, onStatus, onMessage) => ({
    start() {
      feeds += 1;
      if (onStatus !== undefined) socket = onStatus;
      if (onMessage !== undefined) push = onMessage;
    },
    stop() {
      return undefined;
    },
    reconnect,
  });
  el.cache = cache;
  el.api = api;
  document.body.append(el);
  return { el, socket: (status) => { socket(status); }, push: (vehicle, fields) => { push(vehicle, fields); }, reconnect, feeds: () => feeds };
}

async function flush(el: TailsaApp, ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 8; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
  }
}

async function warmCache(username = me.username): Promise<CacheStore> {
  const store = new CacheStore(memoryBackend());
  await store.load();
  await saveBoot(store, { info, me: { ...me, username }, vehicles });
  await store.put(`${READ_PREFIX}summary:1`, { ...summary(1), name: CACHED_NAME });
  return store;
}

const banner = (el: TailsaApp) => el.shadowRoot?.querySelector<HTMLElement>(".link-banner") ?? null;
const bannerText = (el: TailsaApp) => banner(el)?.textContent.replace(/\s+/g, " ").trim();
const screen = (el: TailsaApp) => el.shadowRoot?.querySelector("screen-overview") ?? null;
const screenText = (el: TailsaApp) => screen(el)?.shadowRoot?.textContent ?? "";
const quick = (el: TailsaApp) => [...(screen(el)?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".quick button") ?? [])];

/** An API whose boot calls wait for `release()`. */
function heldBoot(overrides: Partial<Api> = {}) {
  let release: () => void = () => undefined;
  const gate = new Promise<null>((resolve) => {
    release = () => { resolve(null); };
  });
  return { api: fakeApi({ setup: () => gate, ...overrides }), release: () => { release(); } };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  link.end();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("<tailsa-app> opens on its cache", () => {
  it("shows the last known car at once, with a « reconnecting » banner and inactive controls, before the server answers", async () => {
    const cache = await warmCache();
    const { el } = open(fakeApi({ setup: () => NEVER, summary: () => NEVER }), cache);
    await flush(el);
    expect(screenText(el)).toContain(CACHED_NAME);
    expect(bannerText(el)).toBe("Reconnexion au serveur…");
    expect(banner(el)?.getAttribute("role")).toBe("status");
    expect(banner(el)?.getAttribute("aria-live")).toBe("polite");
    expect(banner(el)?.classList.contains("failed")).toBe(false);
    expect(quick(el).length).toBeGreaterThan(0);
    expect(quick(el).every((button) => button.disabled)).toBe(true);
  });

  it("replaces the cached data with the fresh data, enables the controls and drops the banner once connected", async () => {
    const cache = await warmCache();
    const held = heldBoot();
    const { el } = open(held.api, cache);
    await flush(el);
    expect(bannerText(el)).toBe("Reconnexion au serveur…");
    held.release();
    await flush(el);
    expect(banner(el)).toBeNull();
    expect(screenText(el)).not.toContain(CACHED_NAME);
    expect(screenText(el)).toContain("Voiture A");
    expect(quick(el).some((button) => !button.disabled)).toBe(true);
  });

  it("shows the connection error only after the timeout, then retries in the background and recovers", async () => {
    const cache = await warmCache();
    let down = true;
    const sessions = vi.fn(() => (down ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(session)));
    const { el } = open(fakeApi({ session: sessions, summary: (id) => (down ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(summary(id))) }), cache);
    await flush(el);
    expect(bannerText(el)).toBe("Reconnexion au serveur…");
    await flush(el, GRACE - 1 - 1);
    expect(banner(el)?.classList.contains("failed")).toBe(false);
    await flush(el, 2);
    expect(bannerText(el)).toContain("Impossible de joindre le serveur…");
    expect(banner(el)?.getAttribute("role")).toBe("alert");
    expect(banner(el)?.classList.contains("failed")).toBe(true);
    // The cached app is still there, controls still inactive.
    expect(screenText(el)).toContain(CACHED_NAME);
    expect(quick(el).every((button) => button.disabled)).toBe(true);
    const attempts = sessions.mock.calls.length;
    expect(attempts).toBeGreaterThan(1);
    await flush(el, 60_000);
    expect(sessions.mock.calls.length).toBeGreaterThan(attempts);

    down = false;
    // The next background retry (at most 30 s apart) reaches the server.
    for (let second = 0; second < 31 && bannerText(el) !== "Connexion rétablie"; second += 1) await flush(el, 1_000);
    expect(bannerText(el)).toBe("Connexion rétablie");
    await flush(el, 2_000);
    expect(banner(el)).toBeNull();
    expect(quick(el).some((button) => !button.disabled)).toBe(true);
    expect(screenText(el)).not.toContain(CACHED_NAME);
  });

  it("tries again at once when the banner's retry button is used", async () => {
    const cache = await warmCache();
    const sessions = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const { el } = open(fakeApi({ session: sessions }), cache);
    await flush(el, GRACE);
    const before = sessions.mock.calls.length;
    banner(el)?.querySelector("button")?.click();
    await flush(el);
    expect(sessions.mock.calls.length).toBe(before + 1);
  });

  it("goes to the login screen and empties the cache when the session is gone", async () => {
    const cache = await warmCache();
    const signedOut = { ...session, signed_in: false, username: null };
    const { el } = open(fakeApi({ session: () => Promise.resolve(signedOut), info: () => Promise.reject(new AuthRequiredError()) }), cache);
    await flush(el);
    expect(el.shadowRoot?.querySelector("screen-login")).not.toBeNull();
    expect(banner(el)).toBeNull();
    expect(cache.entries()).toEqual([]);
    expect(cache.scope).toBeNull();
  });

  it("empties the cache when the user signs out", async () => {
    const cache = await warmCache();
    const signOut = vi.fn(() => Promise.resolve());
    const { el } = open(fakeApi({ signOut }), cache);
    await flush(el);
    expect(cache.get(BOOT_KEY)).toBeDefined();
    el.dispatchEvent(new CustomEvent("ts-sign-out", { bubbles: true, composed: true }));
    await flush(el, 1000);
    expect(signOut).toHaveBeenCalledOnce();
    expect(cache.entries()).toEqual([]);
    expect(el.shadowRoot?.querySelector("screen-login")).not.toBeNull();
  });

  it("keeps one account's cache for that account: another account starts from nothing", async () => {
    const cache = await warmCache("someone-else");
    const { el } = open(fakeApi(), cache);
    await flush(el, 1000);
    expect(cache.scope).toBe("user:demo");
    expect(JSON.stringify(cache.entries())).not.toContain(CACHED_NAME);
    expect(screenText(el)).not.toContain(CACHED_NAME);
    expect(screenText(el)).toContain("Voiture A");
  });

  it("saves what it reads, and the next open shows it while the server is unreachable", async () => {
    const backend = memoryBackend();
    const first = new CacheStore(backend);
    const a = open(fakeApi(), first);
    await flush(a.el, 1000);
    expect(screenText(a.el)).toContain("Voiture A");
    a.el.remove();
    link.end();

    const second = new CacheStore(backend);
    const b = open(fakeApi({ setup: () => NEVER }), second);
    await flush(b.el);
    expect(screenText(b.el)).toContain("Voiture A");
    expect(bannerText(b.el)).toBe("Reconnexion au serveur…");
  });

  it("keeps a pushed update for the next open", async () => {
    const cache = new CacheStore(memoryBackend());
    const app = open(fakeApi(), cache);
    await flush(app.el, 1000);
    app.push(1, { vehicle_id: 1, battery_level: 42 });
    await flush(app.el, 1000);
    expect((cache.get(`${READ_PREFIX}summary:1`) as { battery_pct: number }).battery_pct).toBe(42);
  });

  it("starts as before, without a banner, when the device has no cache", async () => {
    const { el } = open(fakeApi(), null);
    await flush(el, 1000);
    expect(banner(el)).toBeNull();
    expect(screenText(el)).toContain("Voiture A");
  });
});

describe("<tailsa-app> connection state during the session", () => {
  async function ready(overrides: Partial<Api> = {}) {
    const app = open(fakeApi(overrides));
    await flush(app.el);
    app.socket("online");
    await flush(app.el);
    expect(banner(app.el)).toBeNull();
    return app;
  }

  it("stays quiet when the socket drops but the server still answers", async () => {
    const app = await ready();
    app.socket("reconnecting");
    await flush(app.el);
    expect(banner(app.el)).toBeNull();
    expect(quick(app.el).some((button) => !button.disabled)).toBe(true);
  });

  it("shows « reconnecting », then the error after the timeout, when the socket drops and the server does not answer", async () => {
    let down = false;
    const app = await ready({ info: () => (down ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(info)) });
    down = true;
    app.socket("reconnecting");
    await flush(app.el);
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
    expect(quick(app.el).every((button) => button.disabled)).toBe(true);
    await flush(app.el, GRACE);
    expect(bannerText(app.el)).toContain("Impossible de joindre le serveur…");
    down = false;
    app.socket("online");
    await flush(app.el);
    expect(bannerText(app.el)).toBe("Connexion rétablie");
    expect(quick(app.el).some((button) => !button.disabled)).toBe(true);
  });

  it("treats a gateway error as no answer", async () => {
    let down = false;
    const app = await ready({ info: () => (down ? Promise.reject(new ApiError(502, "Bad Gateway")) : Promise.resolve(info)) });
    down = true;
    app.socket("reconnecting");
    await flush(app.el);
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
  });

  it("follows the REST API: failing requests while the socket is down, then an answer", async () => {
    let notify: (ok: boolean) => void = () => undefined;
    const app = await ready({ reachability: { subscribe: (listener) => ((notify = listener), () => undefined) } });
    app.socket("reconnecting");
    await flush(app.el);
    notify(false);
    await flush(app.el);
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
    notify(true);
    await flush(app.el);
    expect(banner(app.el)).toBeNull();
  });

  it("re-opens the socket when requests fail while it claims to be open", async () => {
    let notify: (ok: boolean) => void = () => undefined;
    const app = await ready({ reachability: { subscribe: (listener) => ((notify = listener), () => undefined) } });
    notify(false);
    await flush(app.el);
    expect(app.reconnect).toHaveBeenCalledOnce();
    // The read did not reach the server: the banner says so even though the socket claims to be open.
    expect(bannerText(app.el)).toBe("Reconnexion au serveur…");
  });

  it("probes again and re-opens a dead socket when the page comes back to the foreground", async () => {
    const app = await ready();
    app.socket("reconnecting");
    await flush(app.el);
    app.reconnect.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(app.el);
    expect(app.reconnect).toHaveBeenCalledOnce();
  });

  it("stops watching the link on sign-in screens, so a login is never blocked", async () => {
    const signedOut = { ...session, signed_in: false, username: null };
    const { el } = open(fakeApi({ session: () => Promise.resolve(signedOut), info: () => Promise.reject(new AuthRequiredError()) }));
    await flush(el);
    expect(el.shadowRoot?.querySelector("screen-login")).not.toBeNull();
    expect(link.connected).toBe(true);
    expect(banner(el)).toBeNull();
  });
});

describe("connection banner markup and style", () => {
  it("sits in the sticky top block with the bars, and carries no inline style", async () => {
    const cache = await warmCache();
    const { el } = open(fakeApi({ setup: () => NEVER }), cache);
    await flush(el);
    const node = banner(el);
    expect(node?.parentElement?.classList.contains("top")).toBe(true);
    expect(el.shadowRoot?.querySelector(".top > header")).not.toBeNull();
    expect(el.shadowRoot?.querySelectorAll("[style]").length).toBe(0);
  });

  it("is red with white-on-danger text when failed, and keeps the side safe areas", () => {
    const css = (TailsaApp.styles as readonly CSSResult[]).map((sheet) => sheet.cssText).join("\n");
    expect(css).toMatch(/\.link-banner\.failed\s*{[^}]*background:\s*var\(--ts-danger\)[^}]*color:\s*var\(--ts-on-danger\)/s);
    expect(css).toMatch(/\.link-banner\s*{[^}]*safe-area-inset-left/s);
    expect(css).toMatch(/\.link-banner\s*{[^}]*safe-area-inset-right/s);
  });

  it("marks nothing as a command it cannot run: the retry button is a real button", async () => {
    const cache = await warmCache();
    const { el } = open(fakeApi({ session: () => Promise.reject(new TypeError("x")) }), cache);
    await flush(el, GRACE);
    const retry = banner(el)?.querySelector("button");
    expect(retry?.getAttribute("type")).toBe("button");
    expect(retry?.disabled).toBe(false);
  });
});
