import type { Summary } from "../api/client.js";

export type Tyres = NonNullable<NonNullable<Summary["live"]["tyres_bar"]>>;
/** What the car says beside the pressures (`live.tyres_detail`); null from an older server or before the first report. */
export type TyresDetail = NonNullable<NonNullable<Summary["live"]["tyres_detail"]>>;
export type Wheel = "front_left" | "front_right" | "rear_left" | "rear_right";
/**
 * `low`: well under the recommended pressure (or under the fixed threshold when the car gave none);
 * `alert`: the car itself flags the tyre; `uneven`: well below the other wheels; `unknown`: no reading.
 */
export type TyreStatus = "ok" | "low" | "alert" | "uneven" | "unknown";
/** The car's warning for one wheel: `hard` (severely out of range) before `soft`; null when none or unknown. */
export type TyreWarning = "soft" | "hard" | null;

export const WHEELS: readonly Wheel[] = ["front_left", "front_right", "rear_left", "rear_right"];
/** Pressure (bar) under which a tyre needs a check when the car gave no recommended pressure. */
export const LOW_BAR = 2.6;
/** Distance (bar) under the recommended pressure beyond which a tyre needs a check: tyres read warmer than cold. */
export const RECOMMENDED_TOLERANCE_BAR = 0.2;
/** Within this distance (bar) of the recommended pressure, a tyre is on target. */
export const ON_TARGET_BAR = 0.05;
/** Largest gap (bar) between a wheel and the highest one before the tyre needs a check. */
export const MAX_SPREAD_BAR = 0.3;
/** Readings older than this are shown as stale: the car only reports its pressures when awake. */
const STALE_MS = 24 * 3_600_000;

export interface WheelReading {
  wheel: Wheel;
  bar: number | null;
  status: TyreStatus;
  /** Distance below the highest known wheel, in bar. */
  gap: number | null;
  /** When the car measured this wheel (ISO), if it said. */
  seenAt: string | null;
  warning: TyreWarning;
  /** Recommended cold pressure of this wheel's axle, in bar. */
  recommended: number | null;
  /** Pressure minus recommended pressure, in bar (negative: under). */
  vsRecommended: number | null;
}

function known(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Hundredths of a bar, so that 3.1 − 2.8 is exactly 0.30 and not 0.30000000000000027. */
const centi = (bar: number): number => Math.round(bar * 100);

function instant(iso: string | null | undefined): string | null {
  return typeof iso === "string" && Number.isFinite(Date.parse(iso)) ? iso : null;
}

function warningOf(one: { soft_warning?: boolean | null; hard_warning?: boolean | null } | null | undefined): TyreWarning {
  if (one?.hard_warning === true) return "hard";
  return one?.soft_warning === true ? "soft" : null;
}

export function wheelReadings(tyres: Partial<Tyres> | null | undefined, detail?: Partial<TyresDetail> | null): WheelReading[] {
  const bars = WHEELS.map((wheel) => known(tyres?.[wheel]));
  const present = bars.filter((bar): bar is number => bar !== null);
  const highest = present.length > 0 ? Math.max(...present) : null;
  return WHEELS.map((wheel, index) => {
    const one = detail?.[wheel];
    const seenAt = instant(one?.last_seen_at);
    const warning = warningOf(one);
    const asked = known(wheel.startsWith("front") ? detail?.recommended_front_bar : detail?.recommended_rear_bar);
    const recommended = asked !== null && asked > 0 ? asked : null;
    const bar = bars[index] ?? null;
    if (bar === null || highest === null) return { wheel, bar: null, status: "unknown", gap: null, seenAt, warning, recommended, vsRecommended: null };
    const low = recommended !== null ? centi(bar) < centi(recommended) - centi(RECOMMENDED_TOLERANCE_BAR) : centi(bar) < centi(LOW_BAR);
    const status: TyreStatus = low ? "low" : warning !== null ? "alert" : centi(highest) - centi(bar) > centi(MAX_SPREAD_BAR) ? "uneven" : "ok";
    const vsRecommended = recommended === null ? null : (centi(bar) - centi(recommended)) / 100;
    return { wheel, bar, status, gap: highest - bar, seenAt, warning, recommended, vsRecommended };
  });
}

export function hasReadings(tyres: Partial<Tyres> | null | undefined): boolean {
  return WHEELS.some((wheel) => known(tyres?.[wheel]) !== null);
}

/** The most recent time the car measured one of the wheels shown, if it said. */
export function latestSeen(readings: readonly WheelReading[]): string | null {
  let latest: string | null = null;
  for (const reading of readings) {
    if (reading.bar === null || reading.seenAt === null) continue;
    if (latest === null || Date.parse(reading.seenAt) > Date.parse(latest)) latest = reading.seenAt;
  }
  return latest;
}

/** The card on the overview: the lowest pressure and whether every known wheel is in range. */
export function tyreSummary(tyres: Partial<Tyres> | null | undefined, detail?: Partial<TyresDetail> | null): { lowest: number | null; ok: boolean; known: number } {
  const readings = wheelReadings(tyres, detail).filter((reading) => reading.bar !== null);
  if (readings.length === 0) return { lowest: null, ok: false, known: 0 };
  return {
    lowest: Math.min(...readings.map((reading) => reading.bar ?? Infinity)),
    ok: readings.every((reading) => reading.status === "ok"),
    known: readings.length,
  };
}

/** Age of a reading: the car's own measure time when it gave one, else the time the server last heard from it. */
export function readingAge(updatedAt: string | null | undefined, now: number): "fresh" | "stale" | "unknown" {
  const at = updatedAt === null || updatedAt === undefined ? Number.NaN : Date.parse(updatedAt);
  if (Number.isNaN(at)) return "unknown";
  return now - at > STALE_MS ? "stale" : "fresh";
}
