import type { CommandName, Controls } from "../api/client.js";
import type { IconName } from "../components/icons.js";
import { t } from "../i18n/i18n.js";

/**
 * Remote controls offered on the Controls page, as in the Tesla app. Each one sends a
 * signed command through the server:
 * - `toggle`: one command or the other depending on the state the car reports (`active`);
 * - `action`: a single command (open, flash…), with a state to show when the car has one;
 * - `pair`: on and off buttons for a feature without a reported state;
 * - `stepper`: a value to set (temperature, charge limit).
 */
export type ControlId =
  | "lock"
  | "climate"
  | "temperature"
  | "defrost"
  | "steering"
  | "sentry"
  | "frunk"
  | "trunk"
  | "charge_port"
  | "charging"
  | "charge_limit"
  | "windows"
  | "flash"
  | "honk"
  | "wake";

interface Base {
  id: ControlId;
  icon: IconName;
}

export type Control =
  | (Base & { kind: "toggle"; active: (c: Controls) => boolean | null; on: CommandName; off: CommandName; needsPlug?: boolean })
  | (Base & { kind: "action"; command: CommandName; active?: (c: Controls) => boolean | null })
  | (Base & { kind: "pair"; on: CommandName; off: CommandName })
  | (Base & {
      kind: "stepper";
      command: CommandName;
      min: number;
      max: number;
      step: number;
      unit: string;
      current: (c: Controls) => number | null;
      fallback: number;
    });

const known = (value: boolean | null | undefined): boolean | null => (typeof value === "boolean" ? value : null);

export const CONTROLS: readonly Control[] = [
  { id: "lock", icon: "lock", kind: "toggle", active: (c) => known(c.locked), on: "lock", off: "unlock" },
  { id: "climate", icon: "fan", kind: "toggle", active: (c) => known(c.climate_on), on: "climate_on", off: "climate_off" },
  {
    id: "temperature",
    icon: "thermometer",
    kind: "stepper",
    command: "set_temperature",
    min: 15,
    max: 28,
    step: 0.5,
    unit: "°C",
    current: (c) => (typeof c.driver_temp_c === "number" ? c.driver_temp_c : null),
    fallback: 21,
  },
  { id: "frunk", icon: "box", kind: "action", command: "open_frunk", active: (c) => known(c.frunk_open) },
  { id: "trunk", icon: "box", kind: "action", command: "actuate_trunk", active: (c) => known(c.trunk_open) },
  {
    id: "charge_port",
    icon: "plug",
    kind: "toggle",
    active: (c) => known(c.charge_port_open),
    on: "open_charge_port",
    off: "close_charge_port",
  },
  { id: "sentry", icon: "eye", kind: "toggle", active: (c) => known(c.sentry), on: "sentry_on", off: "sentry_off" },
  { id: "windows", icon: "window", kind: "toggle", active: (c) => known(c.windows_open), on: "vent_windows", off: "close_windows" },
  { id: "defrost", icon: "wind", kind: "toggle", active: (c) => known(c.preconditioning), on: "defrost_on", off: "defrost_off" },
  { id: "steering", icon: "steering", kind: "pair", on: "steering_heater_on", off: "steering_heater_off" },
  { id: "charging", icon: "zap", kind: "toggle", active: (c) => c.charging, on: "charge_start", off: "charge_stop", needsPlug: true },
  {
    id: "charge_limit",
    icon: "battery",
    kind: "stepper",
    command: "set_charge_limit",
    min: 50,
    max: 100,
    step: 5,
    unit: "%",
    current: (c) => (typeof c.charge_limit_pct === "number" ? c.charge_limit_pct : null),
    fallback: 80,
  },
  { id: "flash", icon: "lightbulb", kind: "action", command: "flash_lights" },
  { id: "honk", icon: "megaphone", kind: "action", command: "honk" },
  { id: "wake", icon: "power", kind: "action", command: "wake" },
];

/** Which `age_s` entry dates the state a control shows, and when that state gets old. */
const AGE: Partial<Record<ControlId, { key: keyof Controls["age_s"]; staleAfterS: number }>> = {
  lock: { key: "locked", staleAfterS: 300 },
  climate: { key: "climate_on", staleAfterS: 300 },
  defrost: { key: "preconditioning", staleAfterS: 300 },
  sentry: { key: "sentry", staleAfterS: 900 },
  windows: { key: "windows_open", staleAfterS: 900 },
  frunk: { key: "frunk_open", staleAfterS: 900 },
  trunk: { key: "trunk_open", staleAfterS: 900 },
  charge_port: { key: "charge_port_open", staleAfterS: 900 },
  charging: { key: "charging", staleAfterS: 900 },
  charge_limit: { key: "charge_limit_pct", staleAfterS: 1800 },
};

/** How long after a command the page waits for the car to confirm it. */
export const CONFIRM_WAIT_MS = 90_000;

/**
 * How much the shown state can be trusted:
 * - `fresh`: the car reported it recently;
 * - `stale`: the last report is older than the control's threshold (`seconds` old);
 * - `unconfirmed`: the car never reported it (a value assumed after a command);
 * - `waiting`: a command was sent and no newer report came yet.
 */
export type Freshness = { kind: "fresh" } | { kind: "stale"; seconds: number } | { kind: "unconfirmed" } | { kind: "waiting" };

/** `null` for a control without a state, or when the state is unknown anyway. */
export function freshness(control: Control, state: Controls, sentAt?: number, now: number = Date.now()): Freshness | null {
  const age = AGE[control.id];
  if (age === undefined) return null;
  const known = control.kind === "toggle" ? control.active(state) : control.kind === "action" ? (control.active?.(state) ?? null) : control.kind === "stepper" ? control.current(state) : null;
  if (known === null) return null;
  const seconds = state.age_s[age.key] ?? null;
  if (sentAt !== undefined && now - sentAt < CONFIRM_WAIT_MS && (seconds === null || seconds * 1000 > now - sentAt)) return { kind: "waiting" };
  if (seconds === null) return { kind: "unconfirmed" };
  return seconds > age.staleAfterS ? { kind: "stale", seconds } : { kind: "fresh" };
}

/** Two climate setpoints the stepper treats as one value (half-degree steps). */
export function sameSetpoint(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.05;
}

/** Shown until the user picks: the controls people use most. */
export const DEFAULT_CONTROLS: readonly ControlId[] = ["lock", "climate", "temperature", "frunk", "trunk", "charge_port", "sentry", "windows"];

const STORAGE_KEY = "tailsa.controls";

/** The controls this device shows, in catalogue order. */
export function shownControls(): ControlId[] {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return [...DEFAULT_CONTROLS];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_CONTROLS];
    const ids = new Set(parsed.filter((item): item is string => typeof item === "string"));
    return CONTROLS.filter((control) => ids.has(control.id)).map((control) => control.id);
  } catch {
    return [...DEFAULT_CONTROLS];
  }
}

export function saveShownControls(ids: readonly ControlId[]): void {
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Private mode or storage full: the choice lasts until the page closes.
  }
}

/** Translation by a key built at run time (`ctl.<id>.on`…); every key exists in both catalogues. */
export const tk = t as unknown as (key: string, ...params: unknown[]) => string;

/** The server's command error code (`key_not_paired`, `refused: …`), in words. */
export function commandErrorText(code: string): string {
  if (code.startsWith("refused: ")) return t("controls.error.refused", code.slice(9));
  switch (code) {
    case "key_not_paired":
    case "vehicle_unavailable":
    case "busy":
    case "failed":
      return tk(`controls.error.${code}`);
    case "no_key":
    case "not_connected":
    case "read_only":
      return tk(`controls.why.${code}`);
    default:
      return code;
  }
}
