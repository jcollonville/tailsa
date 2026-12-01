import { number, unit } from "../lib/format.js";

export interface ChartSeries {
  label: string;
  unit: string;
  decimals: number;
  values: (number | null | undefined)[];
  /**
   * Words for a point without a value (« non mesurée »). When set, a missing value is spelled
   * out in the summary and the table and hatched on the curve, never left as a silent gap.
   */
  missing?: string;
}

export interface ChartData {
  kind: "line" | "area" | "bar";
  title: string;
  /** Extra sentence for the screen-reader summary (for example the altitude origin). */
  note?: string;
  /** Numeric x positions (index or epoch ms), one per value. */
  x: number[];
  /** Human label for each x position, used by the summary and the table. */
  xLabels: string[];
  xTitle: string;
  series: ChartSeries[];
}

/** Line or area charts share a time axis, hatching and the cursor. */
export function isTimed(data: ChartData): boolean {
  return data.kind === "line" || data.kind === "area";
}

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Table cell for one value: the number with its unit, the series' missing words, or a dash. */
export function cellText(series: ChartSeries, index: number): string {
  const value = series.values[index];
  if (!finite(value) && series.missing !== undefined) return series.missing;
  return unit(value, series.decimals, series.unit);
}

/** Index runs `[first, last]` of missing values. */
function missingRuns(values: (number | null | undefined)[]): [number, number][] {
  const runs: [number, number][] = [];
  values.forEach((value, index) => {
    if (finite(value)) return;
    const last = runs.at(-1);
    if (last !== undefined && last[1] === index - 1) last[1] = index;
    else runs.push([index, index]);
  });
  return runs;
}

/** X extents to hatch for missing values: each run reaches halfway to its measured neighbours. */
export function missingRanges(x: number[], values: (number | null | undefined)[]): [number, number][] {
  const at = (index: number) => x[index] ?? 0;
  return missingRuns(values.slice(0, x.length)).map(([first, last]) => [
    first === 0 ? at(0) : (at(first - 1) + at(first)) / 2,
    last === x.length - 1 ? at(last) : (at(last) + at(last + 1)) / 2,
  ]);
}

const MAX_RUNS = 3;

/** « Non mesurée sur 2 points sur 5 (de 14:31 à 14:32) » for the missing runs of `values`, or "". */
function runsSentence(words: string, values: (number | null | undefined)[], labels: string[]): string {
  const runs = missingRuns(values);
  const count = runs.reduce((total, [first, last]) => total + last - first + 1, 0);
  if (count === 0) return "";
  const points = count === 1 ? "1 point" : `${String(count)} points`;
  const where = runs
    .slice(0, MAX_RUNS)
    .map(([first, last]) => (first === last ? (labels[first] ?? "") : `de ${labels[first] ?? ""} à ${labels[last] ?? ""}`))
    .join(", ");
  const more = runs.length > MAX_RUNS ? ", etc." : "";
  return `${words} sur ${points} sur ${String(values.length)} (${where}${more})`;
}

const capital = (words: string) => words.charAt(0).toLocaleUpperCase("fr") + words.slice(1);

/** Per point: null where every series that names its missing values has none (nothing measured at all). */
function unmeasured(data: ChartData): (number | null)[] | null {
  const aware = data.series.filter((series) => series.missing !== undefined);
  if (!isTimed(data) || aware.length === 0) return null;
  return data.x.map((_x, index) => (aware.every((series) => !finite(series.values[index])) ? null : 0));
}

/**
 * X extents to hatch over the full height: only where no measurement at all was made. A single
 * missing series just breaks its own line; the summary, the table and the cursor name it.
 */
export function jointGaps(data: ChartData): [number, number][] {
  const values = unmeasured(data);
  return values === null ? [] : missingRanges(data.x, values);
}

const sentence = (text: string) => (text === "" ? "" : ` ${text}.`);

/** « Aucune mesure sur 1 point sur 40 (16:05) : zone hachurée. » when several series miss together. */
function jointSentence(data: ChartData): string {
  const values = unmeasured(data);
  if (values === null || data.series.filter((series) => series.missing !== undefined).length < 2) return "";
  const text = runsSentence("Aucune mesure", values, data.xLabels);
  return text === "" ? "" : ` ${text} : zone hachurée.`;
}

/** One sentence per series for screen readers: range, mean and latest value, and what is not measured. */
export function summarize(data: ChartData): string {
  const body = data.series
    .map((series) => {
      const points = series.values
        .map((value, index) => ({ value, label: data.xLabels[index] ?? "" }))
        .filter((point): point is { value: number; label: string } => finite(point.value));
      const first = points[0];
      const last = points.at(-1);
      if (first === undefined || last === undefined) {
        return series.missing === undefined
          ? `${series.label} : aucune donnée sur la période.`
          : `${series.label} : ${series.missing} sur toute la période.`;
      }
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
        `moyenne ${show(mean)} sur ${count}. Dernière valeur : ${show(last.value)} (${last.label}).` +
        (series.missing === undefined ? "" : sentence(runsSentence(capital(series.missing), series.values, data.xLabels)))
      );
    })
    .join(" ") + jointSentence(data);
  return data.note ? `${data.note}. ${body}` : body;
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

/** Closed area down to `yBase` (the lower axis, not zero). Missing values start a new polygon. */
export function areaPath(
  x: number[],
  values: (number | null | undefined)[],
  sx: (x: number) => number,
  sy: (y: number) => number,
  yBase: number,
): string {
  const parts: string[] = [];
  let segment: { x: number; y: number }[] = [];
  const flush = () => {
    const first = segment[0];
    const last = segment.at(-1);
    if (first === undefined || last === undefined) return;
    let path = `M${round(first.x)} ${round(yBase)}`;
    for (const point of segment) path += `L${round(point.x)} ${round(point.y)}`;
    path += `L${round(last.x)} ${round(yBase)}Z`;
    parts.push(path);
    segment = [];
  };
  values.forEach((value, index) => {
    const at = x[index];
    if (!finite(value) || at === undefined) {
      flush();
      return;
    }
    segment.push({ x: sx(at), y: sy(value) });
  });
  flush();
  return parts.join("");
}

export function tickLabel(value: number, step: number): string {
  const decimals = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  return number(value, decimals);
}
