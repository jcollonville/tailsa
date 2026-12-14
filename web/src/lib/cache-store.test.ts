import { indexedDB } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { CacheStore, indexedDbBackend, memoryBackend, type Backend } from "./cache-store.js";

const DAY = 86_400_000;

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, tick: (ms: number) => (now += ms) };
}

const backends: [string, () => Backend][] = [
  ["memory", () => memoryBackend()],
  ["IndexedDB", () => indexedDbBackend(indexedDB, `test-${crypto.randomUUID()}`)],
];

describe.each(backends)("CacheStore on %s", (_name, make) => {
  it("returns what it saved, after a reload from the same backend", async () => {
    const backend = make();
    const first = new CacheStore(backend);
    await first.load();
    await first.put("a", { n: 1, list: [1, 2] });
    const second = new CacheStore(backend);
    await second.load();
    expect(second.get("a")).toEqual({ n: 1, list: [1, 2] });
    expect(second.get("missing")).toBeUndefined();
  });

  it("drops entries older than the maximum age and deletes them from the backend", async () => {
    const backend = make();
    const time = clock();
    const first = new CacheStore(backend, { maxAgeMs: 7 * DAY, now: time.now });
    await first.load();
    await first.put("old", 1);
    time.tick(7 * DAY - 1);
    await first.put("recent", 2);
    time.tick(2);
    const second = new CacheStore(backend, { maxAgeMs: 7 * DAY, now: time.now });
    await second.load();
    expect(second.get("old")).toBeUndefined();
    expect(second.get("recent")).toBe(2);
    expect((await backend.readAll()).has("old")).toBe(false);
  });

  it("removes the entries under a prefix and keeps the others", async () => {
    const store = new CacheStore(make());
    await store.load();
    await store.put("read:a", 1);
    await store.put("read:b", 2);
    await store.put("boot", 3);
    await store.removePrefix("read:");
    expect(store.get("read:a")).toBeUndefined();
    expect(store.get("boot")).toBe(3);
  });

  it("keeps an account's data for that account only: another scope wipes it", async () => {
    const backend = make();
    const first = new CacheStore(backend);
    await first.load();
    await first.adopt("user:alice");
    await first.put("read:summary:1", { soc: 80 });
    const same = new CacheStore(backend);
    await same.load();
    expect(same.scope).toBe("user:alice");
    await same.adopt("user:alice");
    expect(same.get("read:summary:1")).toEqual({ soc: 80 });
    const other = new CacheStore(backend);
    await other.load();
    await other.adopt("user:bob");
    expect(other.get("read:summary:1")).toBeUndefined();
    expect(other.scope).toBe("user:bob");
    const again = new CacheStore(backend);
    await again.load();
    expect(again.get("read:summary:1")).toBeUndefined();
    expect(again.scope).toBe("user:bob");
  });

  it("clears everything, scope included", async () => {
    const backend = make();
    const store = new CacheStore(backend);
    await store.load();
    await store.adopt("user:alice");
    await store.put("boot", 1);
    await store.clear();
    expect(store.scope).toBeNull();
    expect(store.get("boot")).toBeUndefined();
    expect((await backend.readAll()).size).toBe(0);
  });

  it("evicts the oldest entries beyond the cap, never a pinned one", async () => {
    const time = clock();
    const store = new CacheStore(make(), { maxEntries: 3, pinned: ["boot"], now: time.now });
    await store.load();
    await store.put("boot", "b");
    for (const key of ["a", "b", "c"]) {
      time.tick(1);
      await store.put(key, key);
    }
    expect(store.get("boot")).toBe("b");
    expect(store.get("a")).toBeUndefined();
    expect(store.get("b")).toBe("b");
    expect(store.get("c")).toBe("c");
  });
});

describe("CacheStore when the backend fails", () => {
  const broken: Backend = {
    readAll: () => Promise.reject(new Error("blocked")),
    put: () => Promise.reject(new Error("quota")),
    delete: () => Promise.reject(new Error("blocked")),
    clear: () => Promise.reject(new Error("blocked")),
  };

  it("never throws: it loads empty and keeps working in memory", async () => {
    const store = new CacheStore(broken);
    await store.load();
    await store.put("a", 1);
    expect(store.get("a")).toBe(1);
    await expect(store.clear()).resolves.toBeUndefined();
    expect(store.get("a")).toBeUndefined();
  });
});
