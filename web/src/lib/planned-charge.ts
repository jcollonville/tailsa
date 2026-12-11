import { t } from "../i18n/i18n.js";
import { clock, localDate, type LocalDate } from "./format.js";

export interface PlannedChargeLabel {
  /** « Prévue demain à 02:00 » */
  text: string;
  /** Full date and time, for the title and the accessible name. */
  full: string;
}

function dayNumber(date: LocalDate): number {
  return Date.UTC(date.y, date.m - 1, date.d) / 86_400_000;
}

/**
 * Day and time of the next planned charge, in the car's timezone: « aujourd'hui », « demain »,
 * the abbreviated weekday up to 6 days away, the short date from 7 days.
 */
export function plannedChargeLabel(
  chargeAt: string,
  timeZone: string,
  nowIso: string,
  tag: string,
): PlannedChargeLabel | null {
  const at = new Date(chargeAt);
  const day = localDate(chargeAt, timeZone);
  const today = localDate(nowIso, timeZone);
  if (Number.isNaN(at.getTime()) || !day || !today) return null;
  const ahead = dayNumber(day) - dayNumber(today);
  const time = clock(chargeAt, timeZone);
  let when: string;
  if (ahead <= 0) when = t("schedule.today");
  else if (ahead === 1) when = t("schedule.tomorrow");
  else if (ahead <= 6) when = new Intl.DateTimeFormat(tag, { weekday: "short", timeZone }).format(at);
  else when = new Intl.DateTimeFormat(tag, { dateStyle: "short", timeZone }).format(at);
  const full = new Intl.DateTimeFormat(tag, { dateStyle: "full", timeStyle: "short", timeZone }).format(at);
  return { text: t("schedule.plannedOn", when, time), full };
}
