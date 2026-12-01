import { describe, expect, it } from "vitest";
import { NNBSP } from "../lib/format.js";
import { linePath, niceTicks, summarize, type ChartData } from "./chart-model.js";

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
