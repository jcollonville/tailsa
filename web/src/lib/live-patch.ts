import type { Location, Summary } from "../api/client.js";

/**
 * What the socket pushes (a `LiveEvent`) is shown as it arrives: the summary and location fields
 * that carry the same readings take the pushed value, with the server's own rules (range falls
 * back to the estimate; energy and time to full only when positive). The next re-read replaces
 * them with what the server stored. Control states are left to that re-read, which also brings
 * their age.
 */
export type Pushed = Record<string, unknown>;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function patchSummary(summary: Summary, pushed: Pushed): Summary {
  const top: Partial<Summary> = {};
  const live: Partial<Summary["live"]> = {};
  if (finite(pushed.battery_level)) top.battery_pct = pushed.battery_level;
  if (finite(pushed.rated_range_km)) top.range_km = pushed.rated_range_km;
  else if (finite(pushed.est_range_km)) top.range_km = pushed.est_range_km;
  if (finite(pushed.charge_limit_soc)) top.limit_pct = pushed.charge_limit_soc;
  if (finite(pushed.speed_kmh)) live.speed_kmh = pushed.speed_kmh;
  if (finite(pushed.charger_power_kw)) live.charger_power_kw = pushed.charger_power_kw;
  if (finite(pushed.charge_energy_added_kwh)) {
    live.charge_energy_added_kwh = pushed.charge_energy_added_kwh > 0 ? pushed.charge_energy_added_kwh : null;
  }
  if (finite(pushed.time_to_full_charge_h)) {
    live.time_to_full_s = pushed.time_to_full_charge_h > 0 ? Math.round(pushed.time_to_full_charge_h * 3600) : null;
  }
  if (typeof pushed.is_dc === "boolean") live.is_dc = pushed.is_dc;
  if (finite(pushed.inside_temp_c)) live.inside_temp_c = pushed.inside_temp_c;
  if (finite(pushed.outside_temp_c)) live.outside_temp_c = pushed.outside_temp_c;
  if (finite(pushed.odometer_km)) live.odometer_km = pushed.odometer_km;
  if (typeof pushed.software_version === "string") live.software_version = pushed.software_version;
  if (Object.keys(top).length === 0 && Object.keys(live).length === 0) return summary;
  return { ...summary, ...top, live: { ...summary.live, ...live } };
}

export function patchLocation(where: Location, pushed: Pushed): Location {
  const next: Partial<Location> = {};
  if (finite(pushed.latitude)) next.latitude = pushed.latitude;
  if (finite(pushed.longitude)) next.longitude = pushed.longitude;
  if (finite(pushed.heading_deg)) next.heading_deg = pushed.heading_deg;
  if (finite(pushed.speed_kmh)) next.speed_kmh = pushed.speed_kmh;
  return Object.keys(next).length === 0 ? where : { ...where, ...next };
}
