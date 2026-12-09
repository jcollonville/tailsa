/**
 * Live updates: the session WebSocket `/api/v1/ws` tells which car changed; when it cannot
 * open (or drops), Tailsa polls instead. While it is open, the page still re-reads every
 * `resyncMs` (visible tab only) and once after a reconnect, so a missed push does not last. Either way the shell only gets a "this car changed"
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
  /** Called with every state message as it arrives (not throttled), to show it without a re-read. */
  onMessage?: (vehicle: number, fields: Record<string, unknown>) => void;
  /** Called when the live channel goes online or starts reconnecting. */
  onStatus?: (status: ConnectionStatus) => void;
  url?: string;
  openSocket?: (url: string) => SocketLike;
  /** Poll period when the socket is unavailable. */
  pollMs?: number;
  /** Minimum time between two change signals. */
  throttleMs?: number;
  /** Minimum time between two change signals when the activity or a control state changed. */
  urgentMs?: number;
  /** Quiet re-read period while the socket is open, for anything a push missed. */
  resyncMs?: number;
  hidden?: () => boolean;
}

export type LiveMode = "idle" | "socket" | "polling";

/** Control states pushed by the server: any change refreshes the screen. A message carries
 * only the ones it read, so the feed merges them per car. */
const CONTROL_FIELDS = [
  "climate_on",
  "is_preconditioning",
  "battery_heater_on",
  "locked",
  "sentry_mode",
  "charge_port_door_open",
  "plugged_in",
  "charging_state",
  "charge_limit_soc",
  "df",
  "dr",
  "pf",
  "pr",
  "ft",
  "rt",
  "fd_window",
  "fp_window",
  "rd_window",
  "rp_window",
] as const;

const places = (digits: number) => (value: number) => value.toFixed(digits);
/** Same rule as `fmt.distance`: a decimal under 100 km, whole kilometres above. */
const distance = (value: number) => value.toFixed(Math.abs(value) < 100 ? 1 : 0);

/**
 * Pushed readings the screens show, each compared at the precision `fmt` prints (lib/format.ts),
 * so a change on screen is a change here and a change below it is not. Merged per car like the
 * control states. The server's summary carries the same readings under other names (`live.*`).
 */
const MEASURES: Record<string, (value: number) => string> = {
  inside_temp_c: places(1),
  outside_temp_c: places(1),
  speed_kmh: places(0),
  charger_power_kw: places(1),
  charge_energy_added_kwh: places(1),
  // Shown as a duration with a minute resolution.
  time_to_full_charge_h: (hours) => String(Math.round(hours * 60)),
  rated_range_km: distance,
  est_range_km: distance,
  // The location screen prints five decimals; the overview map and the heading marker follow it.
  latitude: places(5),
  longitude: places(5),
  heading_deg: places(0),
  tpms_pressure_fl: places(2),
  tpms_pressure_fr: places(2),
  tpms_pressure_rl: places(2),
  tpms_pressure_rr: places(2),
  scheduled_charging_start_time: places(0),
  scheduled_departure_time: places(0),
  off_peak_hours_end_time: places(0),
};

/** Other pushed states the screens show (charge kind, firmware and update badge, cable state,
 * data source, schedule). */
const STATE_FIELDS = [
  "is_dc",
  "software_version",
  "update_status",
  "charge_status",
  "data_source",
  "scheduled_charging_mode",
  "off_peak_charging_enabled",
] as const;

/** What matters for a refresh: activity, battery percent and kilometres as printed, plus the control states, readings and states the message carries. */
export function signature(message: unknown): { vehicle: number; key: string; controls: Record<string, string> } | null {
  if (typeof message !== "object" || message === null) return null;
  const record = message as Record<string, unknown>;
  const vehicle = record.vehicle_id;
  if (typeof vehicle !== "number" || !Number.isInteger(vehicle) || vehicle <= 0) return null;
  const whole = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? String(Math.round(value)) : "-");
  const activity = typeof record.activity === "string" ? record.activity : "-";
  const controls: Record<string, string> = {};
  for (const name of [...CONTROL_FIELDS, ...STATE_FIELDS]) {
    const value = record[name];
    if (typeof value === "boolean" || typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
      controls[name] = String(value);
    }
  }
  for (const [name, show] of Object.entries(MEASURES)) {
    const value = record[name];
    if (typeof value === "number" && Number.isFinite(value)) controls[name] = show(value);
  }
  return { vehicle, key: `${activity}|${whole(record.battery_level)}|${whole(record.odometer_km)}`, controls };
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
  private resync: ReturnType<typeof setInterval> | null = null;
  /** The socket was open once: the next open is a reconnect. */
  private wasOpen = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pending: ReturnType<typeof setTimeout> | null = null;
  private pendingVehicle: number | null | undefined = undefined;
  private pendingDue = 0;
  private lastSignal = Number.NEGATIVE_INFINITY;
  private failures = 0;
  private readonly seen = new Map<number, string>();
  private readonly controls = new Map<number, Record<string, string>>();
  private readonly options: {
    url: string;
    openSocket: (url: string) => SocketLike;
    pollMs: number;
    throttleMs: number;
    urgentMs: number;
    resyncMs: number;
    hidden: () => boolean;
    onChange: (vehicle: number | null) => void;
    onMessage?: (vehicle: number, fields: Record<string, unknown>) => void;
    onStatus?: (status: ConnectionStatus) => void;
  };

  constructor(options: LiveOptions) {
    this.options = {
      url: options.url ?? socketUrl(),
      openSocket: options.openSocket ?? ((url) => new WebSocket(url)),
      pollMs: options.pollMs ?? 60_000,
      throttleMs: options.throttleMs ?? 10_000,
      urgentMs: options.urgentMs ?? 1_000,
      resyncMs: options.resyncMs ?? 45_000,
      hidden: options.hidden ?? (() => typeof document !== "undefined" && document.hidden),
      onChange: options.onChange,
      ...(options.onMessage !== undefined ? { onMessage: options.onMessage } : {}),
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
    for (const timer of [this.poll, this.resync]) if (timer !== null) clearInterval(timer);
    this.retry = this.pending = this.poll = this.resync = null;
    this.wasOpen = false;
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
      // A push can be lost (car change during a drop, server restart): re-read now and then,
      // and at once after a reconnect.
      this.resync ??= setInterval(() => {
        if (!this.options.hidden()) this.signal(null);
      }, this.options.resyncMs);
      if (this.wasOpen && !this.options.hidden()) this.signal(null);
      this.wasOpen = true;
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
      this.options.onMessage?.(found.vehicle, parsed as Record<string, unknown>);
      const before = this.seen.get(found.vehicle);
      this.seen.set(found.vehicle, found.key);
      // Control states and readings are merged: a message without one keeps the last known value,
      // and one the snapshot did not have (null then) is a change.
      const known = this.controls.get(found.vehicle) ?? {};
      const flipped = Object.entries(found.controls).filter(([name, value]) => known[name] !== value).map(([name]) => name);
      this.controls.set(found.vehicle, { ...known, ...found.controls });
      // The first message per car is the snapshot sent on connect: nothing changed yet.
      if (before === undefined) return;
      // A new activity or control state shows within a second; readings follow the slower throttle.
      const urgent = before.split("|")[0] !== found.key.split("|")[0] || flipped.some((name) => !(name in MEASURES));
      if (before !== found.key || flipped.length > 0) this.signal(found.vehicle, urgent);
    };
    socket.onerror = () => {
      // onclose follows and handles the fallback.
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.resync !== null) clearInterval(this.resync);
      this.resync = null;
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

  /** At most one signal per throttle window; a burst ends with one trailing signal. An urgent change uses the short window and pulls a later trailing signal forward. */
  private signal(vehicle: number | null, urgent = false): void {
    const now = Date.now();
    const gap = urgent ? this.options.urgentMs : this.options.throttleMs;
    const wait = Math.max(0, this.lastSignal + gap - now);
    if (wait === 0 && this.pending === null) {
      this.lastSignal = now;
      this.options.onChange(vehicle);
      return;
    }
    this.pendingVehicle = this.pendingVehicle === undefined || this.pendingVehicle === vehicle ? vehicle : null;
    if (this.pending !== null) {
      if (now + wait >= this.pendingDue) return;
      clearTimeout(this.pending);
    }
    this.pendingDue = now + wait;
    this.pending = setTimeout(() => {
      this.pending = null;
      const target = this.pendingVehicle ?? null;
      this.pendingVehicle = undefined;
      this.lastSignal = Date.now();
      this.options.onChange(target);
    }, wait);
  }
}
