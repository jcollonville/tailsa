/**
 * Is the server reachable? The state behind the connection banner and the disabled controls.
 *
 *   connected ──(no source healthy)──▶ connecting ──(grace timeout)──▶ failed
 *       ▲                                  │                              │
 *       └──────────(a source is healthy)───┴──────────────────────────────┘
 *
 * Two sources report: the live `socket` (open or not) and the `rest` API (the last request
 * reached the server or not). The link is healthy while the socket is open or REST answered, **unless
 * the last REST request failed**: a background read that could not reach the server means the data
 * is not being refreshed, whatever the socket says (a socket can stay open while the server behind
 * it is gone, or the proxy answers for it). Only a REST answer clears that. A fresh app starts in
 * `connecting` (`begin`); the error (`failed`) shows only once the grace timeout has passed
 * without any healthy source, never for a blip on open. Retries go on in the background after a
 * failure (the live feed backs off, the shell retries its start), so `failed` ends by itself and
 * shows `restored` for a moment.
 *
 * Until `begin` is called (or after `end`) the link counts as connected: a screen shown alone
 * keeps its controls.
 */

export type LinkPhase = "connecting" | "connected" | "failed";
export type LinkSource = "socket" | "rest";

/** Wait this long without a healthy source before the connection error shows. */
export const CONNECTION_ERROR_GRACE_MS = 10_000;
/** « Connection restored » stays this long after a displayed failure. */
export const RESTORED_MS = 2_000;

export interface LinkOptions {
  graceMs?: number;
  restoredMs?: number;
}

export class LinkMonitor {
  phase: LinkPhase = "connected";
  /** True for a moment after a displayed failure ended. */
  restored = false;
  private watching = false;
  private readonly healthy: Record<LinkSource, boolean> = { socket: false, rest: false };
  /** The last REST request failed and no REST answer came since. */
  private restFailed = false;
  private grace: ReturnType<typeof setTimeout> | null = null;
  private restoredTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly graceMs: number;
  private readonly restoredMs: number;

  constructor(options: LinkOptions = {}) {
    this.graceMs = options.graceMs ?? CONNECTION_ERROR_GRACE_MS;
    this.restoredMs = options.restoredMs ?? RESTORED_MS;
  }

  /** Controls may act: the server is reachable (or nobody is watching). */
  get connected(): boolean {
    return this.phase === "connected";
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The app opens: connecting until a source reports healthy. No-op while already watching. */
  begin(): void {
    if (this.watching) return;
    this.watching = true;
    this.healthy.socket = this.healthy.rest = false;
    this.restFailed = false;
    this.enter("connecting");
  }

  /** Stops watching (signed out, or a screen the link does not concern): connected, no timers. */
  end(): void {
    this.watching = false;
    this.healthy.socket = this.healthy.rest = false;
    this.restFailed = false;
    this.clearTimers();
    this.restored = false;
    this.enter("connected");
  }

  report(source: LinkSource, ok: boolean): void {
    if (!this.watching) return;
    this.healthy[source] = ok;
    if (source === "rest") this.restFailed = !ok;
    if (!this.restFailed && (this.healthy.socket || this.healthy.rest)) {
      // Already connected: nothing to change (a running « restored » notice keeps its time).
      if (this.phase !== "connected") this.enter("connected", this.phase === "failed");
    } else if (this.phase === "connected") {
      this.enter("connecting");
    }
  }

  private enter(phase: LinkPhase, restored = false): void {
    const changed = this.phase !== phase || this.restored !== restored;
    if (phase === "connecting") {
      this.grace ??= setTimeout(() => {
        this.grace = null;
        this.enter("failed");
      }, this.graceMs);
    } else if (this.grace !== null) {
      clearTimeout(this.grace);
      this.grace = null;
    }
    if (this.restoredTimer !== null) {
      clearTimeout(this.restoredTimer);
      this.restoredTimer = null;
    }
    if (restored) {
      this.restoredTimer = setTimeout(() => {
        this.restoredTimer = null;
        this.restored = false;
        this.notify();
      }, this.restoredMs);
    }
    this.phase = phase;
    this.restored = restored;
    if (changed) this.notify();
  }

  private clearTimers(): void {
    if (this.grace !== null) clearTimeout(this.grace);
    if (this.restoredTimer !== null) clearTimeout(this.restoredTimer);
    this.grace = this.restoredTimer = null;
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** The app's one link: the shell drives it, the screens read it. */
export const link = new LinkMonitor();
