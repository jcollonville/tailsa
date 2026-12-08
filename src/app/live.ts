/**
 * Live updates: the session WebSocket `/api/v1/ws` tells which car changed; when it cannot
 * open (or drops), Tailsa polls instead. Either way the shell only gets a "this car changed"
 * signal, throttled, and asks the current screen to refresh quietly in place.
 */

export interface SocketLike {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

/** Reachability of the live channel (socket vs reconnect/poll). */
export type ConnectionStatus = "online" | "reconnecting" | "offline";

export interface LiveOptions {
  /** Called with the car that changed, or `null` for a poll tick (any car). */
  onChange: (vehicle: number | null) => void;
  /** Called when the live channel goes online or starts reconnecting. */
  onStatus?: (status: ConnectionStatus) => void;
  url?: string;
  openSocket?: (url: string) => SocketLike;
  /** Poll period when the socket is unavailable. */
  pollMs?: number;
  /** Minimum time between two change signals. */
  throttleMs?: number;
  hidden?: () => boolean;
}

export type LiveMode = "idle" | "socket" | "polling";

/** Switches the overview shows; a message carries only the ones that changed or were read. */
const SWITCHES = ["climate_on", "locked", "sentry_mode"] as const;

/**
 * What matters for a refresh: activity, battery percent and whole kilometres, plus the
 * switches the message carries (climate, doors, sentry), merged per car by the feed.
 */
export function signature(message: unknown): { vehicle: number; key: string; switches: Record<string, boolean> } | null {
  if (typeof message !== "object" || message === null) return null;
  const record = message as Record<string, unknown>;
  const vehicle = record.vehicle_id;
  if (typeof vehicle !== "number" || !Number.isInteger(vehicle) || vehicle <= 0) return null;
  const whole = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? String(Math.floor(value)) : "-");
  const activity = typeof record.activity === "string" ? record.activity : "-";
  const switches: Record<string, boolean> = {};
  for (const name of SWITCHES) {
    const value = record[name];
    if (typeof value === "boolean") switches[name] = value;
  }
  return { vehicle, key: `${activity}|${whole(record.battery_level)}|${whole(record.odometer_km)}`, switches };
}

function socketUrl(): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}/api/v1/ws`;
}

export class LiveFeed {
  mode: LiveMode = "idle";
  status: ConnectionStatus = "offline";
  private socket: SocketLike | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pending: ReturnType<typeof setTimeout> | null = null;
  private pendingVehicle: number | null | undefined = undefined;
  private lastSignal = Number.NEGATIVE_INFINITY;
  private failures = 0;
  private readonly seen = new Map<number, string>();
  private readonly switches = new Map<number, Record<string, boolean>>();
  private readonly options: {
    url: string;
    openSocket: (url: string) => SocketLike;
    pollMs: number;
    throttleMs: number;
    hidden: () => boolean;
    onChange: (vehicle: number | null) => void;
    onStatus?: (status: ConnectionStatus) => void;
  };

  constructor(options: LiveOptions) {
    this.options = {
      url: options.url ?? socketUrl(),
      openSocket: options.openSocket ?? ((url) => new WebSocket(url)),
      pollMs: options.pollMs ?? 60_000,
      throttleMs: options.throttleMs ?? 10_000,
      hidden: options.hidden ?? (() => typeof document !== "undefined" && document.hidden),
      onChange: options.onChange,
      ...(options.onStatus !== undefined ? { onStatus: options.onStatus } : {}),
    };
  }

  start(): void {
    if (this.mode !== "idle") return;
    this.connect();
  }

  stop(): void {
    this.mode = "idle";
    if (this.socket !== null) {
      const socket = this.socket;
      this.socket = null;
      socket.onclose = null;
      socket.close();
    }
    for (const timer of [this.retry, this.pending]) if (timer !== null) clearTimeout(timer);
    if (this.poll !== null) clearInterval(this.poll);
    this.retry = this.pending = this.poll = null;
    this.setStatus("offline");
  }

  /** Force a reconnect attempt (manual retry from the connection banner). */
  reconnect(): void {
    if (this.mode === "idle") {
      this.start();
      return;
    }
    if (this.socket !== null) {
      const socket = this.socket;
      this.socket = null;
      socket.onclose = null;
      socket.close();
    }
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.connect();
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus?.(status);
  }

  private connect(): void {
    this.setStatus("reconnecting");
    let socket: SocketLike;
    try {
      socket = this.options.openSocket(this.options.url);
    } catch {
      this.fallBack();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      this.failures = 0;
      this.mode = "socket";
      this.setStatus("online");
      if (this.poll !== null) clearInterval(this.poll);
      this.poll = null;
    };
    socket.onmessage = (event) => {
      let parsed: unknown;
      try {
        parsed = typeof event.data === "string" ? JSON.parse(event.data) : null;
      } catch {
        return;
      }
      const found = signature(parsed);
      if (found === null) return;
      const before = this.seen.get(found.vehicle);
      this.seen.set(found.vehicle, found.key);
      // Switches are merged: a message without one keeps the last known value.
      const known = this.switches.get(found.vehicle) ?? {};
      const flipped = Object.entries(found.switches).some(([name, value]) => name in known && known[name] !== value);
      this.switches.set(found.vehicle, { ...known, ...found.switches });
      // The first message per car is the snapshot sent on connect: nothing changed yet.
      if (before !== undefined && (before !== found.key || flipped)) this.signal(found.vehicle);
    };
    socket.onerror = () => {
      // onclose follows and handles the fallback.
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.fallBack();
    };
  }

  /** Poll while the socket is down, and try it again with a growing delay (max 5 min). */
  private fallBack(): void {
    this.mode = "polling";
    this.setStatus("reconnecting");
    this.failures += 1;
    this.poll ??= setInterval(() => {
      if (!this.options.hidden()) this.signal(null);
    }, this.options.pollMs);
    const delay = Math.min(300_000, 5_000 * 2 ** Math.min(6, this.failures - 1));
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = null;
      if (this.mode !== "idle") this.connect();
    }, delay);
  }

  /** At most one signal per throttle window; a burst ends with one trailing signal. */
  private signal(vehicle: number | null): void {
    const now = Date.now();
    const wait = this.lastSignal + this.options.throttleMs - now;
    if (wait <= 0 && this.pending === null) {
      this.lastSignal = now;
      this.options.onChange(vehicle);
      return;
    }
    this.pendingVehicle = this.pendingVehicle === undefined || this.pendingVehicle === vehicle ? vehicle : null;
    this.pending ??= setTimeout(() => {
      this.pending = null;
      const target = this.pendingVehicle ?? null;
      this.pendingVehicle = undefined;
      this.lastSignal = Date.now();
      this.options.onChange(target);
    }, Math.max(0, wait));
  }
}
