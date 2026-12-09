/**
 * Words for the values the API sends (API v2 sends numbers and codes, never sentences).
 * Everything here follows the current language: `t()` for words, `format.ts` for numbers.
 */
import type {
  CarLine,
  ChargeTotals,
  DriveTotals,
  GuideStep,
  Month,
  Notice,
  RecentCharge,
  RecentDrive,
  Schedule,
  Summary,
  WheelOption,
} from "../api/client.js";
import type { Fact } from "../components/ts-summary-strip.js";
import { intlTag, t } from "../i18n/i18n.js";
import type { Messages } from "../i18n/fr.js";
import { ago, clock, dayLabel, duration, fmt, number, unit } from "./format.js";

type Key = keyof Messages;

/** Translation of `prefix + code` when the catalogue has it, else `fallback`. */
function lookup(prefix: string, code: string, fallback: string): string {
  const key = `${prefix}${code}` as Key;
  try {
    const text = (t as (key: Key) => string)(key);
    return text === "undefined" ? fallback : text;
  } catch {
    return fallback;
  }
}

/** Words for a code from the catalogue (`prefix + code`), or the code itself. */
export function lookupText(prefix: string, code: string): string {
  return lookup(prefix, code, code);
}

/** Short local date and time, e.g. "3 Dec 2026, 14:05". */
export function dateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(intlTag(), { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/** "< 50 m", "120 m", "1,2 km" between two drives. */
export function gapDistance(metres: number | null | undefined): string {
  if (typeof metres !== "number" || !Number.isFinite(metres) || metres < 0) return "—";
  if (metres < 50) return t("suspects.gapUnder");
  if (metres < 1000) return unit(Math.round(metres / 10) * 10, 0, "m");
  return fmt.distance(metres / 1000);
}

/** "+0,25 km" odometer difference. */
export function odometerDelta(km: number | null | undefined): string {
  if (typeof km !== "number" || !Number.isFinite(km)) return "—";
  return `${km > 0 ? "+" : ""}${unit(km, 2, "km")}`;
}

export function carName(summary: Pick<Summary, "id" | "name">): string {
  return summary.name ?? t("nav.carN", summary.id);
}

const MODEL_NAMES: Readonly<Record<string, string>> = {
  model3: "Model 3",
  modely: "Model Y",
  models: "Model S",
  modelx: "Model X",
  cybertruck: "Cybertruck",
};

/** Usable text of an API field: trimmed, never the literal "undefined"/"null". */
function fieldText(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  return text === "undefined" || text === "null" ? "" : text;
}

/** "modely" → "Model Y": the server's model code (already a name in summary), or the code itself. */
export function modelName(code: string | null | undefined): string {
  const text = fieldText(code);
  return MODEL_NAMES[text.toLowerCase()] ?? text;
}

/**
 * Full model name shown under the car name: model and trim, e.g. "Model Y LR".
 * Falls back to whichever is known; a trim that already starts with the model is kept as is.
 */
export function carModelLabel(car: { model?: string | null; trim?: string | null }): string {
  const model = modelName(car.model);
  const trim = fieldText(car.trim);
  if (model === "") return trim;
  if (trim === "") return model;
  const lowerTrim = trim.toLowerCase();
  const lowerModel = model.toLowerCase();
  const alreadyNamed =
    lowerTrim === lowerModel || (lowerTrim.startsWith(lowerModel) && /\s/.test(lowerTrim.charAt(lowerModel.length)));
  return alreadyNamed ? trim : `${model} ${trim}`;
}

export function statusLabel(status: Summary["status"]): string {
  return lookup("status.", status, status);
}

/** Plugged in and waiting (not charging): the only state where the overview shows the charge-limit marker. */
export function isPlugged(status: Summary["status"]): boolean {
  return status === "plugged";
}

/** "22:00" from minutes after midnight. */
export function minuteClock(minutes: number): string {
  return `${String(Math.trunc(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function scheduleText(schedule: Schedule | null | undefined): string | null {
  if (!schedule) return null;
  const parts: string[] = [];
  if (schedule.departure) {
    parts.push(typeof schedule.departure_minute === "number" ? t("schedule.departAt", minuteClock(schedule.departure_minute)) : t("schedule.depart"));
  }
  if (schedule.charge) {
    parts.push(typeof schedule.charge_minute === "number" ? t("schedule.chargeAt", minuteClock(schedule.charge_minute)) : t("schedule.charge"));
  }
  if (schedule.off_peak) {
    parts.push(
      typeof schedule.off_peak_end_minute === "number" ? t("schedule.offPeakUntil", minuteClock(schedule.off_peak_end_minute)) : t("schedule.offPeak"),
    );
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** One line under the battery: charging power and time to the limit, speed, or the limit. */
export function liveNote(summary: Summary): string | null {
  const live = summary.live;
  if (summary.status === "charging") {
    const parts = [t("status.charging")];
    if (typeof live.charger_power_kw === "number") parts.push(unit(live.charger_power_kw, 1, "kW"));
    if (typeof live.charge_energy_added_kwh === "number") parts.push(`+${fmt.energy(live.charge_energy_added_kwh)}`);
    if (typeof live.time_to_full_s === "number" && typeof summary.limit_pct === "number") {
      parts.push(t("live.limitIn", fmt.percent(summary.limit_pct), duration(live.time_to_full_s)));
    }
    if (live.is_dc === true) parts.push(t("live.supercharger"));
    return parts.join(" · ");
  }
  if (summary.status === "driving") {
    return typeof live.speed_kmh === "number" ? t("live.driving", fmt.speed(live.speed_kmh)) : null;
  }
  return typeof summary.limit_pct === "number" ? t("live.limit", fmt.percent(summary.limit_pct)) : null;
}

/** The facts under the car card. */
export function carFacts(summary: Summary): Fact[] {
  const live = summary.live;
  const facts: Fact[] = [];
  if (typeof live.locked === "boolean") facts.push({ label: t("live.doors"), value: live.locked ? t("live.locked") : t("live.unlocked") });
  if (typeof live.inside_temp_c === "number") facts.push({ label: t("live.inside"), value: fmt.temperature(live.inside_temp_c) });
  if (typeof live.outside_temp_c === "number") facts.push({ label: t("live.outside"), value: fmt.temperature(live.outside_temp_c) });
  if (typeof live.odometer_km === "number") facts.push({ label: t("live.odometer"), value: unit(live.odometer_km, 0, "km") });
  if (live.sentry === true) facts.push({ label: t("live.sentry"), value: t("live.active") });
  if (live.software_version) facts.push({ label: t("live.software"), value: live.software_version });
  if (live.charge_unknown) facts.push({ label: t("live.charge"), value: t("live.unknown") });
  facts.push({ label: t("live.data"), value: lookup("source.", live.data_source, live.data_source) });
  return facts;
}

export function updatedText(updatedAt: string | null | undefined, nowIso?: string): string {
  return t("live.updated", ago(updatedAt, nowIso));
}

/** « mis à jour à l'instant », to continue a status line after the state. */
export function updatedInline(updatedAt: string | null | undefined, nowIso?: string): string {
  return t("live.updatedInline", ago(updatedAt, nowIso));
}

export function monthFacts(month: Month): Fact[] {
  const facts: Fact[] = [
    { label: t("month.distance"), value: fmt.distance(month.distance_km) },
    { label: t("month.drives"), value: number(month.drives, 0) },
    { label: t("month.efficiency"), value: fmt.whPerKm(month.wh_per_km) },
    { label: t("month.charged"), value: fmt.energy(month.energy_charged_kwh) },
  ];
  if (typeof month.cost === "number") facts.push({ label: t("month.cost"), value: fmt.money(month.cost) });
  return facts;
}

export function driveTotalFacts(totals: DriveTotals): Fact[] {
  return [
    { label: t("totals.drives"), value: number(totals.count, 0) },
    { label: t("totals.distance"), value: fmt.distance(totals.distance_km) },
    { label: t("totals.driving"), value: duration(totals.duration_s) },
    { label: t("totals.energy"), value: fmt.energy(totals.energy_kwh) },
    { label: t("totals.efficiency"), value: fmt.whPerKm(totals.wh_per_km) },
  ];
}

export function chargeTotalFacts(totals: ChargeTotals): Fact[] {
  return [
    { label: t("totals.charges"), value: number(totals.count, 0) },
    { label: t("totals.added"), value: fmt.energy(totals.energy_added_kwh) },
    { label: t("totals.plugged"), value: duration(totals.duration_s) },
    { label: t("totals.cost"), value: fmt.money(totals.cost) },
    { label: t("totals.dcShare"), value: fmt.percent(totals.dc_share_pct) },
  ];
}

/** What a recent drive or charge card shows. */
export interface RecentView {
  when: string;
  open: boolean;
  from: string | null;
  to: string;
  primary: string;
  secondary: string;
}

function when(start: string, timeZone: string): string {
  return `${dayLabel(start, timeZone)} · ${clock(start, timeZone)}`;
}

export function recentDrive(drive: RecentDrive, timeZone: string): RecentView {
  const secondary = [duration(drive.duration_s)];
  if (typeof drive.wh_per_km === "number") secondary.push(fmt.whPerKm(drive.wh_per_km));
  return {
    when: when(drive.start_at, timeZone),
    open: drive.open,
    from: drive.from?.name ?? t("rows.unknownPlace"),
    to: drive.open ? t("rows.onTheWay") : (drive.to?.name ?? t("rows.unknownPlace")),
    primary: fmt.distance(drive.distance_km),
    secondary: secondary.join(" · "),
  };
}

export function recentCharge(charge: RecentCharge, timeZone: string): RecentView {
  const secondary: string[] = [];
  if (typeof charge.start_battery_level === "number" && typeof charge.end_battery_level === "number") {
    secondary.push(`${number(charge.start_battery_level, 0)} → ${fmt.percent(charge.end_battery_level)}`);
  }
  secondary.push(duration(charge.duration_s));
  if (charge.is_dc === true) secondary.push("DC");
  return {
    when: when(charge.start_at, timeZone),
    open: charge.open,
    from: null,
    to: charge.place?.name ?? t("rows.unknownPlace"),
    primary:
      typeof charge.energy_added_kwh === "number" ? `+${fmt.energy(charge.energy_added_kwh)}` : charge.open ? t("rows.inProgress") : "—",
    secondary: secondary.join(" · "),
  };
}

/** Tesla's reason for ignoring the telemetry configuration. */
export function skipReason(code: string | null | undefined): string {
  if (!code) return "—";
  return lookup("skip.", code, code);
}

export function noticeText(notice: Notice): string {
  switch (notice.kind) {
    case "config_skipped":
      return t("notice.config_skipped", skipReason(notice.detail));
    case "listener_error":
      return t("notice.listener_error", notice.detail ?? "—");
    case "tls_rejected":
      return t("notice.tls_rejected", notice.count ?? 0);
    default:
      return lookup("notice.", notice.kind, notice.kind);
  }
}

/** "Aero 18 pouces" / "Gemini 19-inch, black, red calipers". */
export function wheelLabel(wheel: Pick<WheelOption, "name" | "inches" | "finish" | "red_calipers">): string {
  const size = typeof wheel.inches === "number" ? t("wheel.inches", wheel.inches) : "";
  const head = [wheel.name ?? "", size].filter(Boolean).join(" ");
  const parts = [head];
  if (wheel.finish) parts.push(lookup("wheel.", wheel.finish, wheel.finish));
  if (wheel.red_calipers) parts.push(t("wheel.red_calipers"));
  return parts.filter(Boolean).join(", ");
}

export function autoWheelLabel(declared: { name: string; inches: number } | null | undefined): string {
  return declared ? t("wheel.autoDeclared", `${declared.name} ${t("wheel.inches", declared.inches)}`) : t("wheel.auto");
}

/** Scale bar caption: "500 m", "2 km". */
export function scaleLabel(metres: number): string {
  return metres >= 1000 ? unit(metres / 1000, 0, "km") : unit(metres, 0, "m");
}

export function settingLabel(key: string): string {
  return lookup("setting.", key, key);
}

export function settingSource(code: string): string {
  return lookup("settingSource.", code, code);
}

export function settingGroup(code: string): string {
  return lookup("settingGroup.", code, code);
}

/** Value shown in the settings table: words for booleans and the data source. */
export function settingValue(key: string, value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  if (key === "DATA_SOURCE") return lookup("source.", value, value);
  if (value === "true") return t("common.yes");
  if (value === "false") return t("common.no");
  return value;
}

export function bytes(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const units = ["B", "kB", "MB", "GB", "TB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return unit(size, index === 0 || size >= 100 ? 0 : 1, units[index] ?? "B");
}

/** Connection guide: title, help, state word and tone of a step. */
export function stepTitle(step: GuideStep): string {
  return lookup("step.title.", step.id, step.id);
}

export function stepHelp(step: GuideStep): string {
  return lookup("step.help.", step.id, "");
}

export function stepState(step: GuideStep): string {
  return lookup("step.state.", step.state, step.state);
}

export function stepTone(step: GuideStep): string {
  return step.state === "done" ? "ok" : step.state === "error" ? "bad" : step.state === "blocked" ? "warn" : "";
}

export function stepDetail(step: GuideStep): string {
  if (step.state === "blocked") return t("step.needs", step.needs ?? 0);
  const base = lookup(`step.${step.id}.`, step.detail, step.detail);
  const extra: string[] = [];
  if (step.id === "domain" && step.fingerprint) extra.push(t("step.fingerprint", step.fingerprint));
  if (step.id === "account" && step.detail === "missing_scopes") return t("step.account.missing_scopes", step.missing_scopes.join(", "));
  if (step.id === "account" && step.expiring) extra.push(t("step.expiring"));
  if (step.id === "account" && step.refresh_failed) extra.push(t("step.refreshFailed"));
  return [base, ...extra].join(" ");
}

/** Instructions when the step is done by hand. */
export function stepManual(step: GuideStep): string {
  if (step.id === "telemetry") return step.detail === "disabled" ? t("step.manual.telemetryOff") : t("step.manual.telemetryOn");
  return lookup("step.manual.", step.id, "");
}

export function copyLabel(code: string): string {
  return lookup("copy.", code, code);
}

/** One car line of the key or telemetry step. */
export function carLineText(car: CarLine): string {
  const parts: string[] = [];
  if (car.key) parts.push(t("car.key", lookup("key.", car.key, car.key)));
  if (car.config) {
    parts.push(car.config === "skipped" ? t("car.skipped", skipReason(car.skip_reason)) : t("car.config", lookup("config.", car.config, car.config)));
  }
  if (car.config) {
    if (typeof car.message_age_s === "number") {
      const age = car.message_age_s < 60 ? `${String(car.message_age_s)}\u202fs` : car.message_age_s < 3600 ? `${String(Math.trunc(car.message_age_s / 60))}\u202fmin` : `${String(Math.trunc(car.message_age_s / 3600))}\u202fh`;
      parts.push(car.message_stale ? t("car.receivedStale", age) : t("car.received", age));
    } else {
      parts.push(t("car.noMessage"));
    }
  }
  if (car.health) parts.push(lookup("health.", car.health, car.health));
  return parts.join(" — ");
}
