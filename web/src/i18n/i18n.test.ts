import { afterEach, describe, expect, it } from "vitest";
import { en } from "./en.js";
import { fr } from "./fr.js";
import { locale, onLocaleChange, setLocalePreference, systemLocale, t, useLocaleForTests } from "./i18n.js";
import { duration, fmt, number } from "../lib/format.js";

afterEach(() => {
  localStorage.clear();
  useLocaleForTests("fr");
});

describe("catalogues", () => {
  it("have the same keys, none empty", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(fr).sort());
    for (const [key, value] of [...Object.entries(fr), ...Object.entries(en)]) {
      if (typeof value === "string") expect(value.trim(), key).not.toBe("");
    }
  });

  it("give functions the same number of parameters", () => {
    for (const key of Object.keys(fr) as (keyof typeof fr)[]) {
      const a = fr[key];
      const b = en[key];
      expect(typeof b, key).toBe(typeof a);
      if (typeof a === "function" && typeof b === "function") expect(b.length, key).toBe(a.length);
    }
  });
});

describe("language choice", () => {
  it("takes the first supported system language, English otherwise", () => {
    expect(systemLocale(["de-DE", "fr-CA", "en-US"])).toEqual({ locale: "fr", tag: "fr-CA" });
    expect(systemLocale(["en-US", "fr-FR"])).toEqual({ locale: "en", tag: "en-US" });
    expect(systemLocale(["de-DE", "ja"])).toEqual({ locale: "en", tag: "en" });
  });

  it("stores an explicit choice, and forgets it for the system language", () => {
    let calls = 0;
    const stop = onLocaleChange(() => (calls += 1));
    setLocalePreference("en");
    expect(locale()).toBe("en");
    expect(localStorage.getItem("tailsa.locale")).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(t("nav.drives")).toBe("Drives");
    setLocalePreference("system");
    expect(localStorage.getItem("tailsa.locale")).toBeNull();
    expect(calls).toBe(2);
    stop();
  });

  it("formats numbers, durations and parameters in the chosen language", () => {
    useLocaleForTests("en");
    expect(number(12345.6, 1)).toBe("12,345.6");
    expect(fmt.distance(12.34)).toBe("12.3 km");
    expect(duration(90000)).toBe("1 d 1 h");
    expect(t("stats.recomputed", 3)).toBe("3 drives recomputed.");
    useLocaleForTests("fr");
    expect(number(12345.6, 1)).toBe("12 345,6");
    expect(t("stats.recomputed", 3)).toBe("3 trajets recalculés.");
  });
});
