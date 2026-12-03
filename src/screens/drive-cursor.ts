import type { DriveDetail } from "../api/client.js";
import { t } from "../i18n/i18n.js";
import type { LngLat } from "../components/ts-route-map.js";
import { number } from "../lib/format.js";

type Sample = DriveDetail["series"][number];
type RoutePoint = DriveDetail["route"][number];

const MINUTE = 60_000;

/** "14 h 32" in the given zone. */
export function spokenClock(instant: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(
    new Date(instant),
  );
  const hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  return t("cursor.clock", Number(hour), minute);
}

const degrees = (celsius: number | null | undefined) =>
  typeof celsius === "number" && Number.isFinite(celsius) ? `${number(celsius, 0)} °C` : t("cursor.notMeasured");

/**
 * Cursor text, read by screen readers and shown next to the slider:
 * « 14 h 32, 87 km/h, 62 %, altitude 112 m », then temperatures when the drive measured them.
 */
export function cursorText(
  sample: Sample | undefined,
  timeZone: string,
  temperatures = false,
  altitude = false,
): string {
  if (sample === undefined) return "";
  const parts = [spokenClock(sample.recorded_at, timeZone)];
  if (typeof sample.speed_kmh === "number") parts.push(`${number(sample.speed_kmh, 0)} km/h`);
  if (typeof sample.battery_level === "number") parts.push(`${number(sample.battery_level, 0)} %`);
  if (altitude) {
    parts.push(
      typeof sample.elevation_m === "number" && Number.isFinite(sample.elevation_m)
        ? t("cursor.altitude", number(sample.elevation_m, 0))
        : t("cursor.noAltitude"),
    );
  }
  if (temperatures) parts.push(t("cursor.outside", degrees(sample.outside_temp_c)), t("cursor.cabin", degrees(sample.inside_temp_c)));
  return parts.join(", ");
}

/** Index one minute later (direction 1) or earlier (-1); at least one point, clamped to the ends. */
export function minuteStep(samples: Sample[], index: number, direction: 1 | -1): number {
  const current = samples[index];
  if (current === undefined) return 0;
  const target = new Date(current.recorded_at).getTime() + direction * MINUTE;
  let next = index + direction;
  while (next > 0 && next < samples.length - 1) {
    const time = new Date(samples[next]?.recorded_at ?? "").getTime();
    if (direction === 1 ? time >= target : time <= target) break;
    next += direction;
  }
  return Math.max(0, Math.min(samples.length - 1, next));
}

/** Route position closest in time to a sample (route and series are both in time order). */
export function positionAt(route: RoutePoint[], instant: string): LngLat | null {
  if (route.length === 0) return null;
  const time = new Date(instant).getTime();
  let low = 0;
  let high = route.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (new Date(route[mid]?.recorded_at ?? "").getTime() < time) low = mid + 1;
    else high = mid;
  }
  const after = route[low];
  const before = route[Math.max(0, low - 1)];
  const pick =
    before !== undefined && after !== undefined &&
    Math.abs(new Date(before.recorded_at).getTime() - time) < Math.abs(new Date(after.recorded_at).getTime() - time)
      ? before
      : after;
  return pick === undefined ? null : [pick.longitude, pick.latitude];
}
