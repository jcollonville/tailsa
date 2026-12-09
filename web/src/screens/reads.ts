/**
 * What each screen read last, per API session: a page opened again shows it at once and reads
 * again behind it (stale-while-revalidate), instead of blanking to « Chargement… » first.
 * In memory only, dropped with the session (`forgetReads`) and bounded.
 */
const MAX_ENTRIES = 60;
const sessions = new WeakMap<object, Map<string, unknown>>();

export function remembered(api: object, key: string): unknown {
  return sessions.get(api)?.get(key);
}

export function remember(api: object, key: string, data: unknown): void {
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

/** Signed out or session lost: nothing read for that user may show to the next one. */
export function forgetReads(api: object): void {
  sessions.delete(api);
}
