import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../api/client.js";
import { CacheStore, memoryBackend } from "../lib/cache-store.js";
import { attachSink, remember, remembered } from "../screens/reads.js";
import { driveTotals, fakeApi, info, me, settle, vehicles } from "../test/fixtures.js";
import { hydrateReads, readsSink, saveBoot } from "./cache.js";
import { listRoute } from "./routes.js";
import { prefetchBase } from "./prefetch.js";
import { link } from "./link.js";
import { clearCarImages, CAR_IMAGE_CACHE } from "./car-images.js";
import "../screens/screen-list.js";
import "../screens/screen-drive.js";
import "../screens/screen-charge.js";
import "../screens/screen-stats.js";

const offline = () => Promise.reject(new TypeError("Failed to fetch"));

/** Everything the base pages read fails, as when the server is down or the device is offline. */
function downApi(): Api {
  return fakeApi({
    driveList: offline, chargeList: offline, drive: offline, charge: offline,
    series: offline, temperatureBins: offline, quality: offline,
  });
}

/** A device that saw a session: the reads of `fill` were saved, then the app was closed. */
async function deviceAfter(fill: (api: Api) => Promise<void>): Promise<CacheStore> {
  const backend = memoryBackend();
  const store = new CacheStore(backend);
  await store.load();
  await saveBoot(store, { info, me, vehicles });
  const online = fakeApi();
  const sink = readsSink(store, 0);
  attachSink(online, sink);
  await fill(online);
  await sink.flush();
  const reopened = new CacheStore(backend);
  await reopened.load();
  return reopened;
}

type Screen = HTMLElement & { updateComplete: Promise<boolean> };

async function mountOffline(tag: string, props: Record<string, unknown>, store: CacheStore): Promise<Screen> {
  const api = downApi();
  attachSink(api, readsSink(store, 0));
  hydrateReads(store, api);
  const el = document.createElement(tag) as Screen;
  Object.assign(el, { api, ...props });
  document.body.append(el);
  await settle(el);
  return el;
}

const textOf = (el: Screen) => el.shadowRoot?.textContent.replace(/\s+/g, " ") ?? "";

afterEach(() => {
  link.end();
  document.body.replaceChildren();
});

describe("base data readable offline from the cache", () => {
  it("trips list, including the pages loaded after the first", async () => {
    const store = await deviceAfter(async (api) => {
      const page = await api.driveList(1, {});
      remember(api, "drives:/v/1/drives", { totals: page.totals, items: page.items, next: null });
    });
    history.replaceState(null, "", "/v/1/drives");
    const el = await mountOffline("screen-list", { route: listRoute("drives", 1) }, store);
    expect(textOf(el)).not.toContain("Chargement");
    expect(el.shadowRoot?.querySelector(".notice.alert")).toBeNull();
    expect(textOf(el)).toMatch(/km/);
  });

  it("charges list", async () => {
    const store = await deviceAfter(async (api) => {
      const page = await api.chargeList(1, {});
      remember(api, "charges:/v/1/charges", { totals: page.totals, items: page.items, next: null });
    });
    history.replaceState(null, "", "/v/1/charges");
    const el = await mountOffline("screen-list", { route: listRoute("charges", 1) }, store);
    expect(el.shadowRoot?.querySelector(".notice.alert")).toBeNull();
    expect(textOf(el)).toMatch(/kWh/);
  });

  it("trip detail with its track points", async () => {
    const store = await deviceAfter(async (api) => {
      remember(api, "drive:5", await api.drive(5));
    });
    const el = await mountOffline("screen-drive", { vehicle: 1, drive: 5 }, store);
    expect(el.shadowRoot?.querySelector(".notice.alert")).toBeNull();
    expect(textOf(el)).not.toContain("Chargement");
    expect(textOf(el).length).toBeGreaterThan(50);
  });

  it("charge detail", async () => {
    const store = await deviceAfter(async (api) => {
      remember(api, "charge:5", await api.charge(5));
    });
    const el = await mountOffline("screen-charge", { vehicle: 1, charge: 5 }, store);
    expect(el.shadowRoot?.querySelector(".notice.alert")).toBeNull();
    expect(textOf(el).length).toBeGreaterThan(50);
  });

  for (const [period, count, query] of [["week", 12, "?period=week"], ["month", 12, ""], ["year", 5, "?period=year"]] as const) {
    it(`stats, ${period}`, async () => {
      const store = await deviceAfter((api) => prefetchBase(api, [1]));
      history.replaceState(null, "", `/v/1/stats${query}`);
      const el = await mountOffline("screen-stats", { route: { name: "stats", vehicle: 1, period, count } }, store);
      expect(el.shadowRoot?.querySelector(".notice.alert")).toBeNull();
      expect(textOf(el)).not.toContain("Chargement");
      expect(textOf(el)).toMatch(/km/);
    });
  }
});

describe("pages loaded by scrolling the trips list", () => {
  it("are remembered too, so the offline list shows them", async () => {
    const { driveRow } = await import("../test/fixtures.js");
    let call = 0;
    const api = fakeApi({
      driveList: () => {
        call += 1;
        return Promise.resolve(
          call === 1
            ? { items: [driveRow], totals: driveTotals, next: { before: "2026-11-30T08:00:00Z", before_id: 41 } }
            : { items: [{ ...driveRow, id: 42 }], totals: driveTotals, next: null },
        );
      },
    });
    const el = document.createElement("screen-list") as Screen & { loadMore(): Promise<void> };
    Object.assign(el, { api, route: listRoute("drives", 1) });
    document.body.append(el);
    await settle(el);
    await el.loadMore();
    await settle(el);
    const kept = remembered(api, "drives:/v/1/drives") as { items: { id: number }[] };
    expect(kept.items.map((row) => row.id)).toEqual([41, 42]);
  });
});

describe("prefetch of the base pages after a successful start", () => {
  it("remembers the first page of trips and charges, the three stats periods and the newest details", async () => {
    const api = fakeApi();
    await prefetchBase(api, [1]);
    expect(remembered(api, "drives:/v/1/drives")).toBeDefined();
    expect(remembered(api, "charges:/v/1/charges")).toBeDefined();
    for (const key of ["stats:/v/1/stats?period=week", "stats:/v/1/stats", "stats:/v/1/stats?period=year"]) {
      expect(remembered(api, key), key).toBeDefined();
    }
    expect(remembered(api, "drive:41")).toBeDefined();
  });

  it("keeps a list the user already loaded further, and never throws when the server fails", async () => {
    const api = fakeApi();
    remember(api, "drives:/v/1/drives", { totals: {}, items: ["more pages"], next: null });
    await prefetchBase(api, [1]);
    expect((remembered(api, "drives:/v/1/drives") as { items: unknown[] }).items).toEqual(["more pages"]);
    await expect(prefetchBase(downApi(), [1, 2])).resolves.toBeUndefined();
  });
});

describe("car images on sign-out", () => {
  it("deletes the car image cache, and does nothing without a Cache API", async () => {
    const deleted: string[] = [];
    Object.defineProperty(globalThis, "caches", { configurable: true, value: { delete: (name: string) => (deleted.push(name), Promise.resolve(true)) } });
    await clearCarImages();
    expect(deleted).toEqual([CAR_IMAGE_CACHE]);
    Object.defineProperty(globalThis, "caches", { configurable: true, value: undefined });
    await expect(clearCarImages()).resolves.toBeUndefined();
  });
});
