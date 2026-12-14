import type { Info, Me, Vehicle } from "../api/client.js";
import type { CacheStore } from "../lib/cache-store.js";
import { forgetReads, hydrate, type ReadsSink } from "../screens/reads.js";

/** Key of the last boot answer (user, cars, server info). Reads are stored under `read:`. */
export const BOOT_KEY = "boot";
export const READ_PREFIX = "read:";

export interface BootSnapshot {
  info: Info;
  me: Me;
  vehicles: Vehicle[];
}

/** The account a cache belongs to. */
export function scopeOf(me: Me): string {
  return `user:${me.username}`;
}

/**
 * Saved with the account scope (another account wipes what was there). The anti-CSRF token is
 * never kept, nor the VIN and position of the car list: the cached shell needs neither.
 */
export async function saveBoot(store: CacheStore, snapshot: BootSnapshot): Promise<void> {
  await store.adopt(scopeOf(snapshot.me));
  await store.put(BOOT_KEY, {
    info: snapshot.info,
    me: { ...snapshot.me, csrf: "" },
    vehicles: snapshot.vehicles.map((car) => ({ ...car, vin: "", latitude: null, longitude: null })),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The last boot answer, or null when none was kept or it does not look like one. */
export function loadBoot(store: CacheStore): BootSnapshot | null {
  const raw = store.get(BOOT_KEY);
  if (!isRecord(raw) || !isRecord(raw["me"]) || !isRecord(raw["info"]) || !Array.isArray(raw["vehicles"])) return null;
  if (typeof raw["me"]["username"] !== "string" || typeof raw["me"]["admin"] !== "boolean") return null;
  const vehicles = raw["vehicles"] as unknown[];
  if (!vehicles.every((car) => isRecord(car) && typeof car["id"] === "number")) return null;
  return raw as unknown as BootSnapshot;
}

/** Puts the cached reads back in the API's memory so the screens seed from them. */
export function hydrateReads(store: CacheStore, api: object): void {
  hydrate(
    api,
    store
      .entries()
      .filter(([key]) => key.startsWith(READ_PREFIX))
      .map(([key, value]): [string, unknown] => [key.slice(READ_PREFIX.length), value]),
  );
}

export interface DeviceReads extends ReadsSink {
  /** Writes what is pending now (the page is going to the background). */
  flush(): Promise<void>;
}

/** Copies reads to the cache, batched: a burst of live updates is one write per key. */
export function readsSink(store: CacheStore, delayMs = 400): DeviceReads {
  const pending = new Map<string, unknown>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = async () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const batch = [...pending];
    pending.clear();
    await Promise.all(batch.map(([key, data]) => store.put(READ_PREFIX + key, data)));
  };
  return {
    save(key, data) {
      pending.set(key, data);
      timer ??= setTimeout(() => {
        void flush();
      }, delayMs);
    },
    clear() {
      pending.clear();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      void store.removePrefix(READ_PREFIX);
    },
    flush,
  };
}

/** Signed out or session lost: nothing stays on the device, in memory or in the cache. */
export async function wipe(store: CacheStore, api: object): Promise<void> {
  forgetReads(api);
  await store.clear();
}
