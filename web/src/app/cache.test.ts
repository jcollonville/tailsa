import { afterEach, describe, expect, it, vi } from "vitest";
import { CacheStore, memoryBackend } from "../lib/cache-store.js";
import { info, me, vehicles } from "../test/fixtures.js";
import { BOOT_KEY, READ_PREFIX, loadBoot, readsSink, saveBoot, scopeOf, wipe } from "./cache.js";
import { attachSink, remember, remembered } from "../screens/reads.js";

async function open(): Promise<CacheStore> {
  const store = new CacheStore(memoryBackend());
  await store.load();
  return store;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("boot snapshot", () => {
  it("round-trips the user, the cars and the server info, bound to the account", async () => {
    const store = await open();
    await saveBoot(store, { info, me, vehicles });
    const back = loadBoot(store);
    expect(back?.me.username).toBe(me.username);
    expect(back?.vehicles.map((car) => car.id)).toEqual(vehicles.map((car) => car.id));
    expect(back?.info.api_version).toBe(info.api_version);
    expect(store.scope).toBe(scopeOf(me));
  });

  it("never stores the CSRF token, the VIN or the positions of the car list", async () => {
    const store = await open();
    await saveBoot(store, { info, me: { ...me, csrf: "csrf-secret" }, vehicles: vehicles.map((car) => ({ ...car, vin: "TESTVIN0000000000", latitude: 1.5, longitude: 2.5 })) });
    const raw = JSON.stringify(store.entries());
    expect(raw).not.toContain("csrf-secret");
    expect(raw).not.toContain("TESTVIN0000000000");
    expect(raw).not.toContain("1.5");
    const back = loadBoot(store);
    expect(back?.me.csrf).toBe("");
    expect(back?.vehicles[0]?.vin).toBe("");
  });

  it("is null when nothing, or something malformed, was stored", async () => {
    const store = await open();
    expect(loadBoot(store)).toBeNull();
    await store.put(BOOT_KEY, { me: 3, vehicles: "x" });
    expect(loadBoot(store)).toBeNull();
  });

  it("changing account drops the previous account's reads and snapshot", async () => {
    const store = await open();
    await saveBoot(store, { info, me, vehicles });
    await store.put(`${READ_PREFIX}summary:1`, { soc: 1 });
    await saveBoot(store, { info, me: { ...me, username: "someone-else" }, vehicles });
    expect(store.get(`${READ_PREFIX}summary:1`)).toBeUndefined();
    expect(store.scope).toBe("user:someone-else");
  });
});

describe("reads sink", () => {
  it("saves a read under the read prefix, once for a burst, with the latest value", async () => {
    vi.useFakeTimers();
    const store = await open();
    const put = vi.spyOn(store, "put");
    const sink = readsSink(store, 300);
    sink.save("summary:1", { soc: 1 });
    sink.save("summary:1", { soc: 2 });
    sink.save("where:1", { place: "x" });
    expect(put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledTimes(2);
    expect(store.get(`${READ_PREFIX}summary:1`)).toEqual({ soc: 2 });
    expect(store.get(`${READ_PREFIX}where:1`)).toEqual({ place: "x" });
  });

  it("flush writes at once", async () => {
    const store = await open();
    const sink = readsSink(store, 60_000);
    sink.save("summary:1", 1);
    await sink.flush();
    expect(store.get(`${READ_PREFIX}summary:1`)).toBe(1);
  });

  it("clear forgets pending writes and removes the stored reads, not the snapshot", async () => {
    vi.useFakeTimers();
    const store = await open();
    await saveBoot(store, { info, me, vehicles });
    await store.put(`${READ_PREFIX}old`, 1);
    const sink = readsSink(store, 300);
    sink.save("pending", 1);
    sink.clear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.get(`${READ_PREFIX}old`)).toBeUndefined();
    expect(store.get(`${READ_PREFIX}pending`)).toBeUndefined();
    expect(loadBoot(store)).not.toBeNull();
  });

  it("is what remember writes through once attached", async () => {
    const store = await open();
    const api = {};
    const sink = readsSink(store, 0);
    attachSink(api, sink);
    remember(api, "summary:2", { soc: 7 });
    await sink.flush();
    expect(store.get(`${READ_PREFIX}summary:2`)).toEqual({ soc: 7 });
    expect(remembered(api, "summary:2")).toEqual({ soc: 7 });
  });
});

describe("wipe", () => {
  it("empties the persistent cache and the memory of the API", async () => {
    const store = await open();
    const api = {};
    attachSink(api, readsSink(store, 0));
    await saveBoot(store, { info, me, vehicles });
    remember(api, "summary:1", 1);
    await wipe(store, api);
    expect(loadBoot(store)).toBeNull();
    expect(store.scope).toBeNull();
    expect(store.entries()).toEqual([]);
    expect(remembered(api, "summary:1")).toBeUndefined();
  });
});
