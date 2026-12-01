import { number, unit } from "../lib/format.js";

export interface ChartSeries {
  label: string;
  unit: string;
  decimals: number;
  values: (number | null | undefined)[];
}

export interface ChartData {
  kind: "line" | "bar";
  title: string;
  /** Numeric x positions (index or epoch ms), one per value. */
  x: number[];
  /** Human label for each x position, used by the summary and the table. */
  xLabels: string[];
  xTitle: string;
  series: ChartSeries[];
}

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** One sentence per series for screen readers: range, mean and latest value. */
export function summarize(data: ChartData): string {
  return data.series
    .map((series) => {
      const points = series.values
        .map((value, index) => ({ value, label: data.xLabels[index] ?? "" }))
        .filter((point): point is { value: number; label: string } => finite(point.value));
      const first = points[0];
      const last = points.at(-1);
      if (first === undefined || last === undefined) return `${series.label} : aucune donnée sur la période.`;
      let min = first;
      let max = first;
      let total = 0;
      for (const point of points) {
        if (point.value < min.value) min = point;
        if (point.value > max.value) max = point;
        total += point.value;
      }
      const show = (value: number) => unit(value, series.decimals, series.unit);
      const mean = total / points.length;
      const count = points.length === 1 ? "1 valeur" : `${points.length} valeurs`;
      return (
        `${series.label} : de ${show(min.value)} (${min.label}) à ${show(max.value)} (${max.label}), ` +
        `moyenne ${show(mean)} sur ${count}. Dernière valeur : ${show(last.value)} (${last.label}).`
      );
    })
    .join(" ");
}

const round = (value: number) => Number(value.toPrecision(12));

/** Round axis ticks covering [min, max] with about `count` steps. */
export function niceTicks(min: number, max: number, count: number): number[] {
  let low = min;
  let high = max;
  if (!finite(low) || !finite(high)) return [];
  if (low === high) {
    low -= 1;
    high += 1;
  }
  const raw = (high - low) / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((nice) => nice * magnitude >= raw - 1e-12) ?? 10) * magnitude;
  const start = Math.floor(round(low / step)) * step;
  const end = Math.ceil(round(high / step)) * step;
  const ticks: number[] = [];
  for (let tick = start; tick <= end + step / 2; tick += step) ticks.push(round(tick));
  return ticks;
}

/** SVG path through the defined points; a missing value starts a new segment. */
export function linePath(
  x: number[],
  values: (number | null | undefined)[],
  sx: (x: number) => number,
  sy: (y: number) => number,
): string {
  let path = "";
  let pen = false;
  values.forEach((value, index) => {
    const at = x[index];
    if (!finite(value) || at === undefined) {
      pen = false;
      return;
    }
    path += `${pen ? "L" : "M"}${round(sx(at))} ${round(sy(value))}`;
    pen = true;
  });
  return path;
}

export function tickLabel(value: number, step: number): string {
  const decimals = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  return number(value, decimals);
}
