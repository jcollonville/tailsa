/** Smallest filled width (%) so that an almost empty battery still shows. */
const MIN_FILL = 3;

export type BatteryBar = {
  /** Filled width, % of the bar. */
  fill: number;
  /** Position of the charge-limit marker, % of the bar; `null` when there is no limit below 100 %. */
  limit: number | null;
  /** Width of the hatched part after the marker, % of the bar. */
  reserve: number;
};

/** Geometry of the battery bar for a level and a charge limit, both in %. */
export function batteryBar(level: number | null | undefined, limit: number | null | undefined): BatteryBar | null {
  if (typeof level !== "number" || !Number.isFinite(level)) return null;
  const fill = Math.min(100, Math.max(MIN_FILL, level));
  const capped = typeof limit === "number" && Number.isFinite(limit) && limit > 0 && limit < 100;
  return { fill, limit: capped ? limit : null, reserve: capped ? 100 - limit : 0 };
}

/**
 * Horizontal shift of the small label under the charge-limit marker, in % of the label's own width.
 * The label sits at `left: limit%`; shifting it by `-limit%` of its width keeps it centered on the
 * marker in the middle and flush with the bar edge at 0 % and 100 %.
 */
export function limitLabelShift(limit: number): number {
  return 0 - Math.min(100, Math.max(0, limit));
}
