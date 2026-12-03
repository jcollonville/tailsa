import type { ChartData, ChartSeries } from "../components/chart-model.js";
import { t } from "../i18n/i18n.js";
import { clock } from "../lib/format.js";

export type TimeChartOptions = {
  kind?: ChartData["kind"];
  note?: string;
};

/** Build a time line (or area) chart from samples that carry `recorded_at`. */
export function timeChart<T extends { recorded_at: string }>(
  title: string,
  samples: T[],
  series: (Omit<ChartSeries, "values"> & { pick: (sample: T) => number | null | undefined })[],
  timeZone: string,
  options: TimeChartOptions = {},
): ChartData {
  const chart: ChartData = {
    kind: options.kind ?? "line",
    title,
    x: samples.map((sample) => new Date(sample.recorded_at).getTime()),
    xLabels: samples.map((sample) => clock(sample.recorded_at, timeZone)),
    xTitle: t("chart.time"),
    series: series.map(({ pick, ...rest }) => ({ ...rest, values: samples.map(pick) })),
  };
  if (options.note !== undefined) chart.note = options.note;
  return chart;
}

/** True when at least one value of the chart is a finite number. */
export function hasData(chart: ChartData): boolean {
  return chart.series.some((series) => series.values.some((value) => typeof value === "number" && Number.isFinite(value)));
}
