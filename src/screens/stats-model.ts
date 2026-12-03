import type { Bucket, Period, TempBin } from "../api/client.js";
import type { ChartData } from "../components/chart-model.js";
import { localDate, number, shortMonths } from "../lib/format.js";

/** Label of a bucket from its UTC start, read in the vehicle's local calendar. */
export function bucketLabel(start: string, period: Period, timeZone: string): string {
  const date = localDate(start, timeZone);
  if (date === null) return "—";
  if (period === "year") return String(date.y);
  if (period === "month") return `${shortMonths()[date.m - 1] ?? ""} ${String(date.y)}`;
  return `${String(date.d)} ${shortMonths()[date.m - 1] ?? ""}`;
}

export function bucketTitle(period: Period): string {
  return period === "week" ? "Semaine du" : period === "month" ? "Mois" : "Année";
}

export function statsCharts(buckets: Bucket[], bins: TempBin[], period: Period, timeZone: string): ChartData[] {
  const x = buckets.map((_bucket, index) => index);
  const xLabels = buckets.map((bucket) => bucketLabel(bucket.start, period, timeZone));
  const xTitle = bucketTitle(period);
  const one = (title: string, unit: string, decimals: number, pick: (bucket: Bucket) => number | null | undefined, kind: "bar" | "line" = "bar"): ChartData => ({
    kind,
    title,
    x,
    xLabels,
    xTitle,
    series: [{ label: title, unit, decimals, values: buckets.map(pick) }],
  });
  const sortedBins = [...bins].sort((a, b) => a.temp_c_bucket - b.temp_c_bucket);
  return [
    one("Distance", "km", 0, (b) => b.distance_km),
    one("Consommation", "Wh/km", 0, (b) => b.wh_per_km, "line"),
    {
      kind: "bar",
      title: "Énergie chargée",
      x,
      xLabels,
      xTitle,
      series: [
        { label: "Normale (AC)", unit: "kWh", decimals: 1, values: buckets.map((b) => b.ac_energy_kwh) },
        { label: "Rapide (DC)", unit: "kWh", decimals: 1, values: buckets.map((b) => b.dc_energy_kwh) },
      ],
    },
    one("Coût de recharge", "€", 2, (b) => b.charge_cost),
    one("Autonomie estimée à 100 %", "km", 0, (b) => b.range_at_100_km, "line"),
    one("Perte d'autonomie à l'arrêt", "km/jour", 1, (b) => b.idle_range_loss_km_per_day),
    {
      kind: "bar",
      title: "Consommation selon la température extérieure",
      x: sortedBins.map((_bin, index) => index),
      xLabels: sortedBins.map((bin) => `${number(bin.temp_c_bucket, 0)} à ${number(bin.temp_c_bucket + 5, 0)} °C`),
      xTitle: "Température",
      series: [{ label: "Consommation", unit: "Wh/km", decimals: 0, values: sortedBins.map((bin) => bin.wh_per_km) }],
    },
  ];
}
