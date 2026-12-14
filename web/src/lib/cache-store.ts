/**
 * Small persistent key-value cache for what the app last read from the server, so it can show
 * it at once on the next open (the refresh runs behind it).
 *
 * Why IndexedDB and not localStorage: it is asynchronous (the shell reads it without blocking the
 * first paint), stores structured values without one big JSON string to parse on every start, and
 * has room for a few hundred KB of readings. localStorage stays for the small per-device
 * preferences. Every operation is best effort: a blocked or full store (private mode, quota)
 * makes the cache a memory-only one, never an error.
 *
 * Privacy: this keeps the signed-in user's readings on the device. The shell empties it on
 * sign-out and on a lost session, and it is bound to one account (`adopt`): another account
 * signing in on the device starts from nothing.
 */

export interface StoredEntry {
  value: unknown;
  savedAt: number;
}

export interface Backend {
  readAll(): Promise<Map<string, StoredEntry>>;
  put(key: string, entry: StoredEntry): Promise<void>;
  delete(keys: string[]): Promise<void>;
  clear(): Promise<void>;
}

export function memoryBackend(): Backend {
  const rows = new Map<string, StoredEntry>();
  return {
    readAll: () => Promise.resolve(new Map(rows)),
    put: (key, entry) => {
      rows.set(key, entry);
      return Promise.resolve();
    },
    delete: (keys) => {
      for (const key of keys) rows.delete(key);
      return Promise.resolve();
    },
    clear: () => {
      rows.clear();
      return Promise.resolve();
    },
  };
}

const STORE = "kv";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error("IndexedDB request failed"));
    };
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    };
  });
}

/** One object store `kv` (out-of-line keys) in database `name`. */
export function indexedDbBackend(factory: IDBFactory, name = "tailsa-cache"): Backend {
  let opened: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(name, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => {
        resolve(req.result);
      };
      req.onerror = () => {
        reject(req.error ?? new Error("IndexedDB open failed"));
      };
      req.onblocked = () => {
        reject(new Error("IndexedDB open blocked"));
      };
    });
    // A failed open is retried by the next call.
    opened.catch(() => {
      opened = null;
    });
    return opened;
  };
  const store = async (mode: IDBTransactionMode) => {
    const tx = (await open()).transaction(STORE, mode);
    return { tx, store: tx.objectStore(STORE) };
  };
  return {
    async readAll() {
      const { tx, store: kv } = await store("readonly");
      const [keys, values] = await Promise.all([request(kv.getAllKeys()), request(kv.getAll() as IDBRequest<StoredEntry[]>)]);
      await finished(tx);
      return new Map(keys.flatMap((key, index): [string, StoredEntry][] => (typeof key === "string" ? [[key, values[index] as StoredEntry]] : [])));
    },
    async put(key, entry) {
      const { tx, store: kv } = await store("readwrite");
      kv.put(entry, key);
      await finished(tx);
    },
    async delete(keys) {
      const { tx, store: kv } = await store("readwrite");
      for (const key of keys) kv.delete(key);
      await finished(tx);
    },
    async clear() {
      const { tx, store: kv } = await store("readwrite");
      kv.clear();
      await finished(tx);
    },
  };
}

/** The browser's IndexedDB as a backend, or `null` when there is none. */
export function browserBackend(): Backend | null {
  return typeof indexedDB === "undefined" ? null : indexedDbBackend(indexedDB);
}

export interface CacheOptions {
  /** Entries older than this are dropped when loaded. */
  maxAgeMs?: number;
  /** Beyond this many entries the oldest are evicted on write. */
  maxEntries?: number;
  /** Keys never evicted by the cap (the scope marker is always one). */
  pinned?: readonly string[];
  now?: () => number;
}

const SCOPE = "scope";
export const CACHE_MAX_AGE_MS = 7 * 86_400_000;

/** In-memory mirror of the backend: `get` is synchronous once `load` is done; writes go through. */
export class CacheStore {
  private readonly rows = new Map<string, StoredEntry>();
  private readonly maxAgeMs: number;
  private readonly maxEntries: number;
  private readonly pinned: ReadonlySet<string>;
  private readonly now: () => number;

  constructor(
    private readonly backend: Backend,
    options: CacheOptions = {},
  ) {
    this.maxAgeMs = options.maxAgeMs ?? CACHE_MAX_AGE_MS;
    this.maxEntries = options.maxEntries ?? 100;
    this.pinned = new Set([SCOPE, ...(options.pinned ?? [])]);
    this.now = options.now ?? Date.now;
  }

  /** The account the entries belong to (see `adopt`), or null. */
  get scope(): string | null {
    const value = this.rows.get(SCOPE)?.value;
    return typeof value === "string" ? value : null;
  }

  /** Reads the backend; expired entries are dropped (and deleted). Never throws. */
  async load(): Promise<void> {
    this.rows.clear();
    let all: Map<string, StoredEntry>;
    try {
      all = await this.backend.readAll();
    } catch {
      return;
    }
    const cutoff = this.now() - this.maxAgeMs;
    const expired: string[] = [];
    for (const [key, entry] of all) {
      // Whatever a foreign or older writer left there is not trusted.
      const saved = (entry as Partial<StoredEntry> | undefined)?.savedAt;
      if (typeof saved !== "number" || saved < cutoff) expired.push(key);
      else this.rows.set(key, entry);
    }
    if (expired.length > 0) await this.attempt(() => this.backend.delete(expired));
  }

  get(key: string): unknown {
    return this.rows.get(key)?.value;
  }

  /** Every entry except the scope marker. */
  entries(): [string, unknown][] {
    return [...this.rows].filter(([key]) => key !== SCOPE).map(([key, entry]) => [key, entry.value]);
  }

  async put(key: string, value: unknown): Promise<void> {
    const entry = { value, savedAt: this.now() };
    this.rows.set(key, entry);
    await this.attempt(() => this.backend.put(key, entry));
    await this.evict();
  }

  async removePrefix(prefix: string): Promise<void> {
    const keys = [...this.rows.keys()].filter((key) => key.startsWith(prefix) && key !== SCOPE);
    for (const key of keys) this.rows.delete(key);
    if (keys.length > 0) await this.attempt(() => this.backend.delete(keys));
  }

  /** Binds the cache to one account: another account's entries are wiped first. */
  async adopt(scope: string): Promise<void> {
    if (this.scope !== scope) await this.clear();
    if (this.scope !== scope) await this.put(SCOPE, scope);
  }

  async clear(): Promise<void> {
    this.rows.clear();
    await this.attempt(() => this.backend.clear());
  }

  private async evict(): Promise<void> {
    const over = this.rows.size - this.maxEntries;
    if (over <= 0) return;
    const oldest = [...this.rows]
      .filter(([key]) => !this.pinned.has(key))
      .sort((a, b) => a[1].savedAt - b[1].savedAt)
      .slice(0, over)
      .map(([key]) => key);
    for (const key of oldest) this.rows.delete(key);
    if (oldest.length > 0) await this.attempt(() => this.backend.delete(oldest));
  }

  private async attempt(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch {
      // Best effort: the memory mirror still serves this session.
    }
  }
}
