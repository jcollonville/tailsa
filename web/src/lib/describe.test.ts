import { afterEach, describe, expect, it } from "vitest";
import { useLocaleForTests } from "../i18n/i18n.js";
import { connection, summary } from "../test/fixtures.js";
import { NNBSP } from "./format.js";
import {
  autoWheelLabel,
  bytes,
  carFacts,
  carLineText,
  carModelLabel,
  driveTotalFacts,
  gapDistance,
  liveNote,
  noticeText,
  scheduleText,
  settingLabel,
  settingValue,
  stepDetail,
  stepTitle,
  updatedInline,
  wheelLabel,
} from "./describe.js";

afterEach(() => {
  useLocaleForTests("fr");
});

describe("words for API values", () => {
  it("builds the schedule line in the car clock", () => {
    const schedule = { departure: true, departure_minute: 450, charge: false, off_peak: true, off_peak_end_minute: 360 };
    expect(scheduleText(schedule)).toBe("Départ programmé à 07:30 · Heures creuses jusqu'à 06:00");
    useLocaleForTests("en");
    expect(scheduleText(schedule)).toBe("Departure at 07:30 · Off-peak until 06:00");
    expect(scheduleText(null)).toBeNull();
  });

  it("describes charging, driving and the charge limit", () => {
    const car = summary(1);
    expect(liveNote(car)).toBe("Limite de charge 80 %");
    expect(
      liveNote({ ...car, status: "charging", live: { ...car.live, charger_power_kw: 7.2, time_to_full_s: 3900, is_dc: false } }),
    ).toBe("En charge · 7,2 kW · 80 % dans 1 h 05");
    useLocaleForTests("en");
    expect(liveNote({ ...car, status: "driving", live: { ...car.live, speed_kmh: 87 } })).toBe("Driving at 87 km/h");
  });

  it("lists the car facts with the data source", () => {
    const facts = carFacts(summary(1));
    expect(facts).toContainEqual({ label: "Portes", value: "Verrouillées" });
    expect(facts.at(-1)).toEqual({ label: "Données", value: "Interrogation" });
  });

  it("formats totals, distances and sizes in the language", () => {
    expect(driveTotalFacts({ count: 1234, distance_km: 23.4, duration_s: 1800 })[0]?.value).toBe("1 234");
    expect(gapDistance(30)).toBe("< 50 m");
    expect(gapDistance(124)).toBe("120 m");
    useLocaleForTests("en");
    expect(bytes(125_829_120)).toBe("120 MB");
    expect(gapDistance(1240)).toBe("1.2 km");
  });

  it("names wheels from their parts", () => {
    expect(wheelLabel({ name: "Gemini", inches: 19, finish: "black", red_calipers: true })).toBe("Gemini 19 pouces, noires, étriers rouges");
    expect(autoWheelLabel({ name: "Aero", inches: 18 })).toBe("Automatique (d'après la voiture : Aero 18 pouces)");
    useLocaleForTests("en");
    expect(wheelLabel({ name: null, inches: 18, finish: "black", red_calipers: false })).toBe("18-inch, black");
    expect(autoWheelLabel(null)).toBe("Automatic");
  });

  it("words telemetry notices with Tesla's reason", () => {
    expect(noticeText({ alert: true, kind: "config_skipped", detail: "missing_key" })).toBe(
      "Tesla a ignoré la configuration (clé virtuelle absente). Corrigez-la puis renvoyez-la.",
    );
    useLocaleForTests("en");
    expect(noticeText({ alert: true, kind: "tls_rejected", count: 2 })).toContain("2 TLS handshake");
  });

  it("labels settings by their key and keeps unknown keys readable", () => {
    expect(settingLabel("POLL_PARKED_SECS")).toBe("Poll à l'arrêt (s)");
    expect(settingLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(settingValue("DATA_SOURCE", "telemetry")).toBe("Télémétrie");
    expect(settingValue("MQTT_ENABLED", "false")).toBe("Non");
    expect(settingValue("NOMINATIM_CONTACT", null)).toBe("—");
  });

  it("words the connection guide", () => {
    const [app, key] = connection.steps;
    if (app === undefined || key === undefined) throw new Error("fixture");
    expect(stepTitle(app)).toBe("Application Tesla");
    expect(stepDetail(key)).toBe("Ajoutez la clé virtuelle sur chaque véhicule.");
    expect(stepDetail({ ...key, state: "blocked", detail: "needs_step", needs: 3 })).toBe("Nécessite l'étape 3.");
    expect(stepDetail({ ...app, id: "account", detail: "missing_scopes", missing_scopes: ["vehicle_cmds"] })).toBe(
      "Scopes manquants : vehicle_cmds.",
    );
    const car = key.cars[0];
    if (car === undefined) throw new Error("fixture");
    expect(carLineText(car)).toBe("clé pas appariée");
    useLocaleForTests("en");
    expect(carLineText({ ...car, key: null, config: "sent", message_age_s: 125, message_stale: true })).toBe(
      "configuration sent — Received 2 min ago, too old to replace polling",
    );
  });
});

describe("carModelLabel", () => {
  it("names the model and the trim together", () => {
    expect(carModelLabel({ model: "Model Y", trim: "LR" })).toBe("Model Y LR");
    expect(carModelLabel({ model: "Model 3", trim: "Performance" })).toBe("Model 3 Performance");
  });

  it("reads the server's model codes", () => {
    expect(carModelLabel({ model: "modely", trim: "LR" })).toBe("Model Y LR");
    expect(carModelLabel({ model: "model3", trim: "SR+" })).toBe("Model 3 SR+");
    expect(carModelLabel({ model: "models", trim: "Plaid" })).toBe("Model S Plaid");
    expect(carModelLabel({ model: "modelx", trim: null })).toBe("Model X");
    expect(carModelLabel({ model: "cybertruck", trim: "Cyberbeast" })).toBe("Cybertruck Cyberbeast");
  });

  it("falls back to whichever of model and trim is known", () => {
    expect(carModelLabel({ model: "Model Y", trim: null })).toBe("Model Y");
    expect(carModelLabel({ model: null, trim: "LR" })).toBe("LR");
    expect(carModelLabel({ model: "  ", trim: " LR " })).toBe("LR");
  });

  it("never shows undefined, and nothing when both are missing", () => {
    expect(carModelLabel({})).toBe("");
    expect(carModelLabel({ model: null, trim: null })).toBe("");
    expect(carModelLabel({ model: "undefined", trim: "undefined" })).toBe("");
  });

  it("does not repeat a model the trim already names", () => {
    expect(carModelLabel({ model: "Model Y", trim: "Model Y Long Range" })).toBe("Model Y Long Range");
    expect(carModelLabel({ model: "Model 3", trim: "Model 3 Long Range" })).toBe("Model 3 Long Range");
    expect(carModelLabel({ model: "Cybertruck", trim: "Cybertruck AWD" })).toBe("Cybertruck AWD");
  });

  it("does not mistake a different model sharing a prefix", () => {
    expect(carModelLabel({ model: "Model S", trim: "Model SX" })).toBe("Model S Model SX");
  });
});

describe("updatedInline", () => {
  const now = "2026-12-01T12:00:00Z";
  it("says it in a sentence that continues the status line", () => {
    expect(updatedInline("2026-12-01T11:59:50Z", now)).toBe("mis à jour à l'instant");
    expect(updatedInline("2026-12-01T11:50:00Z", now)).toBe(`mis à jour il y a 10${NNBSP}min`);
    expect(updatedInline(null, now)).toBe("mis à jour jamais");
    useLocaleForTests("en");
    expect(updatedInline("2026-12-01T11:59:50Z", now)).toBe("updated just now");
    expect(updatedInline("2026-12-01T10:00:00Z", now)).toBe(`updated 2${NNBSP}h ago`);
  });
});
