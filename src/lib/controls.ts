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
    current: () => null,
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
