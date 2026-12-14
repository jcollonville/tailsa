/**
 * What each screen read last, per API session: a page opened again shows it at once and reads
 * again behind it (stale-while-revalidate), instead of blanking to « Chargement… » first.
 * Held in memory and bounded. A `ReadsSink` (the shell attaches one) also keeps a copy on the
 * device, so the next app open starts from it (`app/cache.ts`). Dropped with the session
 * (`forgetReads`, memory and device copy alike).
 */
const MAX_ENTRIES = 60;
const sessions = new WeakMap<object, Map<string, unknown>>();

/** Where reads are copied to outlive the page (the device cache). Never throws into the screens. */
export interface ReadsSink {
  save(key: string, data: unknown): void;
  clear(): void;
}
const sinks = new WeakMap<object, ReadsSink>();

export function attachSink(api: object, sink: ReadsSink): void {
  sinks.set(api, sink);
}

export function remembered(api: object, key: string): unknown {
  return sessions.get(api)?.get(key);
}

function store(api: object, key: string, data: unknown): void {
  let reads = sessions.get(api);
  if (reads === undefined) {
    reads = new Map();
    sessions.set(api, reads);
  }
  // Re-insert so the oldest entry is the least recently written one.
  reads.delete(key);
  reads.set(key, data);
  for (const oldest of reads.keys()) {
    if (reads.size <= MAX_ENTRIES) break;
    reads.delete(oldest);
  }
}

export function remember(api: object, key: string, data: unknown): void {
  store(api, key, data);
  try {
    sinks.get(api)?.save(key, data);
  } catch {
    // The device copy is best effort.
  }
}

/** Fills the memory from the device cache, without writing it back. */
export function hydrate(api: object, entries: Iterable<[string, unknown]>): void {
  for (const [key, data] of entries) store(api, key, data);
}

/** Signed out, session lost or data changed: nothing read before may show to the next user. */
export function forgetReads(api: object): void {
  sessions.delete(api);
  try {
    sinks.get(api)?.clear();
  } catch {
    // Same: best effort.
  }
}
