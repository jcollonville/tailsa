import { describe, expect, it } from "vitest";
import { NNBSP } from "../lib/format.js";
import { areaPath, cellText, jointGaps, linePath, missingRanges, niceTicks, summarize, type ChartData } from "./chart-model.js";

const data: ChartData = {
  kind: "bar",
  title: "Distance",
  x: [0, 1, 2],
  xLabels: ["sept.", "oct.", "nov."],
  xTitle: "Mois",
  series: [{ label: "Distance", unit: "km", decimals: 0, values: [120, null, 480] }],
};

describe("summarize", () => {
  it("states range, mean and latest value in French", () => {
    expect(summarize(data)).toBe(
      `Distance : de 120${NNBSP}km (sept.) à 480${NNBSP}km (nov.), moyenne 300${NNBSP}km sur 2 valeurs. Dernière valeur : 480${NNBSP}km (nov.).`,
    );
  });

  it("says when there is nothing to show", () => {
    expect(summarize({ ...data, series: [{ label: "Distance", unit: "km", decimals: 0, values: [null, null, null] }] })).toBe(
      "Distance : aucune donnée sur la période.",
    );
  });
});

describe("missing measurements", () => {
  const temps: ChartData = {
    kind: "line",
    title: "Température",
    x: [0, 10, 20, 30, 40],
    xLabels: ["14:30", "14:31", "14:32", "14:33", "14:34"],
    xTitle: "Heure",
    series: [
      { label: "Extérieur", unit: "°C", decimals: 1, missing: "non mesurée", values: [4, null, null, 5, 6] },
      { label: "Habitacle", unit: "°C", decimals: 1, missing: "non mesurée", values: [null, null, null, null, null] },
    ],
  };

  it("says which points are not measured instead of hiding them", () => {
    const text = summarize(temps);
    expect(text).toContain(`Extérieur : de 4,0${NNBSP}°C (14:30) à 6,0${NNBSP}°C (14:34)`);
    expect(text).toContain("Non mesurée sur 2 points sur 5 (de 14:31 à 14:32).");
    expect(text).toContain("Habitacle : non mesurée sur toute la période.");
    expect(text).not.toContain("0,0");
  });

  const [outside] = temps.series;
  const [distance] = data.series;
  if (outside === undefined || distance === undefined) throw new Error("fixture");

  it("writes the missing text in table cells, never 0 or a dash", () => {
    expect(cellText(outside, 1)).toBe("non mesurée");
    expect(cellText(outside, 0)).toBe(`4,0${NNBSP}°C`);
    expect(cellText(distance, 1)).toBe("—");
  });

  it("finds the stretches to hatch on the curve", () => {
    expect(missingRanges(temps.x, outside.values)).toEqual([[5, 25]]);
    expect(missingRanges(temps.x, [null, 1, 2, 3, null])).toEqual([[0, 5], [35, 40]]);
    expect(missingRanges(temps.x, [1, 2, 3, 4, 5])).toEqual([]);
  });

  it("hatches only where every measured series is missing", () => {
    const both: ChartData = {
      ...temps,
      series: [
        { label: "Extérieur", unit: "°C", decimals: 1, missing: "non mesurée", values: [4, null, null, null, 6] },
        { label: "Habitacle", unit: "°C", decimals: 1, missing: "non mesurée", values: [19, 19, null, null, 20] },
      ],
    };
    expect(jointGaps(both)).toEqual([[15, 35]]);
    expect(summarize(both)).toContain("Aucune mesure sur 2 points sur 5 (de 14:32 à 14:33) : zone hachurée.");
    const oneMissing: ChartData = {
      ...both,
      series: [
        { label: "Extérieur", unit: "°C", decimals: 1, missing: "non mesurée", values: [4, null, null, null, 6] },
        { label: "Habitacle", unit: "°C", decimals: 1, missing: "non mesurée", values: [19, 19, 19, 19, 20] },
      ],
    };
    expect(jointGaps(oneMissing)).toEqual([]);
    expect(summarize(oneMissing)).not.toContain("Aucune mesure");
    expect(jointGaps(data)).toEqual([]);
  });
});

describe("niceTicks", () => {
  it("covers the range with round steps", () => {
    expect(niceTicks(0, 480, 5)).toEqual([0, 100, 200, 300, 400, 500]);
    expect(niceTicks(-3.2, 7.9, 4)).toEqual([-5, 0, 5, 10]);
  });

  it("handles a flat series", () => {
    expect(niceTicks(50, 50, 4)).toEqual([49, 49.5, 50, 50.5, 51]);
  });
});

describe("linePath", () => {
  it("breaks the line on missing values", () => {
    const path = linePath([0, 1, 2, 3], [1, null, 3, 4], (x) => x * 10, (y) => 100 - y * 10);
    expect(path).toBe("M0 90M20 70L30 60");
  });
});

describe("areaPath", () => {
  it("closes each measured run down to the lower axis, not to zero", () => {
    const path = areaPath([0, 1, 2, 3], [1, null, 3, 4], (x) => x * 10, (y) => 100 - y * 10, 80);
    expect(path).toBe("M0 80L0 90L0 80ZM20 80L20 70L30 60L30 80Z");
  });
});

describe("summarize note", () => {
  it("reads the altitude origin in the summary", () => {
    const chart: ChartData = {
      kind: "area",
      title: "Altitude (estimée d'après le relief)",
      note: "estimée d'après le relief",
      x: [0, 1],
      xLabels: ["09:00", "09:15"],
      xTitle: "Heure",
      series: [{ label: "Altitude", unit: "m", decimals: 0, missing: "non mesurée", values: [100, 120] }],
    };
    expect(summarize(chart).startsWith("estimée d'après le relief.")).toBe(true);
    expect(jointGaps(chart)).toEqual([]);
  });
});
