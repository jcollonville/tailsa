// Ported from tesla-rs ui/src/format.js (MIT OR Apache-2.0). French output is unchanged
// (same strings as the former server console); English follows the same rules.
import { locale } from "../i18n/i18n.js";

export const NNBSP = "\u202f";

interface Words {
  days: readonly string[];
  months: readonly string[];
  shortMonths: readonly string[];
  group: string;
  decimal: string;
  dayUnit: string;
  today: string;
  yesterday: string;
  never: string;
  justNow: string;
  ago: (amount: string) => string;
  unknownPlace: string;
}

const WORDS: Record<"fr" | "en", Words> = {
  fr: {
    days: ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"],
    months: ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
    shortMonths: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
    group: NNBSP,
    decimal: ",",
    dayUnit: "j",
    today: "Aujourd'hui",
    yesterday: "Hier",
    never: "jamais",
    justNow: "à l'instant",
    ago: (amount) => `il y a ${amount}`,
    unknownPlace: "Lieu inconnu",
  },
  en: {
    days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
    months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    shortMonths: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    group: ",",
    decimal: ".",
    dayUnit: "d",
    today: "Today",
    yesterday: "Yesterday",
    never: "never",
    justNow: "just now",
    ago: (amount) => `${amount} ago`,
    unknownPlace: "Unknown place",
  },
};

const words = (): Words => WORDS[locale()];

/** Short month names in the current language ("janv.", "Jan"). */
export function shortMonths(): readonly string[] {
  return words().shortMonths;
}

export function number(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return "—";
  const { group, decimal } = words();
  const text = Math.abs(value).toFixed(decimals);
  const [whole = "", fraction] = text.split(".");
  let grouped = "";
  for (let index = 0; index < whole.length; index += 1) {
    if (index > 0 && (whole.length - index) % 3 === 0) grouped += group;
    grouped += whole.charAt(index);
  }
  const negative = value < 0 && /[1-9]/.test(text);
  const sign = negative ? "−" : "";
  if (fraction === undefined) return sign + grouped;
  return `${sign}${grouped}${decimal}${fraction}`;
}

type Num = number | null | undefined;

export function unit(value: Num, decimals: number, suffix: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${number(value, decimals)}${NNBSP}${suffix}`;
}

export function duration(seconds: Num): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.trunc(seconds));
  if (total < 60) return `${total}${NNBSP}s`;
  const minutes = Math.trunc((total + 30) / 60);
  if (minutes < 60) return `${minutes}${NNBSP}min`;
  const hours = Math.trunc(minutes / 60);
  const rest = minutes % 60;
  if (hours >= 24) return `${Math.trunc(hours / 24)}${NNBSP}${words().dayUnit} ${hours % 24}${NNBSP}h`;
  return `${hours}${NNBSP}h${NNBSP}${String(rest).padStart(2, "0")}`;
}

export function efficiency(energyKwh: Num, distanceKm: Num): number | null {
  if (energyKwh && distanceKm && energyKwh > 0 && distanceKm > 0.05) return (energyKwh * 1000) / distanceKm;
  return null;
}

export function clock(iso: string, timeZone = "Europe/Paris"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  let hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  if (hour === "24") hour = "00";
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

export interface LocalDate {
  y: number;
  m: number;
  d: number;
}

export function localDate(iso: string, timeZone = "Europe/Paris"): LocalDate | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

function sameDay(left: LocalDate | null, right: LocalDate | null): boolean {
  return left !== null && right !== null && left.y === right.y && left.m === right.m && left.d === right.d;
}

function shiftDay(date: LocalDate, days: number): LocalDate {
  const utc = new Date(Date.UTC(date.y, date.m - 1, date.d));
  utc.setUTCDate(utc.getUTCDate() + days);
  return { y: utc.getUTCFullYear(), m: utc.getUTCMonth() + 1, d: utc.getUTCDate() };
}

function weekdayIndex(date: LocalDate): number {
  return (new Date(Date.UTC(date.y, date.m - 1, date.d)).getUTCDay() + 6) % 7;
}

function capitalize(text: string): string {
  return text.charAt(0).toLocaleUpperCase(locale()) + text.slice(1);
}

export function longDate(date: LocalDate, withYear: boolean): string {
  const { days, months } = words();
  const text = `${days[weekdayIndex(date)] ?? ""} ${date.d} ${months[date.m - 1] ?? ""}`;
  return withYear ? `${text} ${date.y}` : text;
}

export function dayLabel(iso: string, timeZone = "Europe/Paris", nowIso?: string): string {
  const date = localDate(iso, timeZone);
  const today = localDate(nowIso ?? new Date().toISOString(), timeZone);
  if (!date || !today) return "—";
  if (sameDay(date, today)) return words().today;
  if (sameDay(date, shiftDay(today, -1))) return words().yesterday;
  return capitalize(longDate(date, date.y !== today.y));
}

/**
 * For titles like "Drive yesterday at 09:00" (French: "Trajet d'hier à 09:00"):
 * "d'hier", "d'aujourd'hui", "du lundi 16 novembre"; "yesterday", "today", "on Monday 16 November".
 */
export function ofTheDay(iso: string, timeZone = "Europe/Paris", nowIso?: string): string {
  const label = dayLabel(iso, timeZone, nowIso);
  const lower = label.toLocaleLowerCase(locale());
  if (locale() === "en") {
    if (label === WORDS.en.today || label === WORDS.en.yesterday) return lower;
    return `on ${label}`;
  }
  if (lower === "hier" || lower === "aujourd'hui") return `d'${lower}`;
  return `du ${lower}`;
}

export function dayKey(iso: string, timeZone = "Europe/Paris"): string {
  const date = localDate(iso, timeZone);
  return date ? `${date.y}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}` : "";
}

export function ago(iso: string | null | undefined, nowIso?: string): string {
  const w = words();
  if (!iso) return w.never;
  const at = new Date(iso).getTime();
  const now = new Date(nowIso ?? Date.now()).getTime();
  if (!Number.isFinite(at) || !Number.isFinite(now)) return w.never;
  const secs = Math.trunc((now - at) / 1000);
  if (secs < 45) return w.justNow;
  const minutes = Math.trunc((secs + 30) / 60);
  if (minutes < 60) return w.ago(`${minutes}${NNBSP}min`);
  const hours = Math.trunc(minutes / 60);
  if (hours < 48) return w.ago(`${hours}${NNBSP}h`);
  return w.ago(`${Math.trunc(hours / 24)}${NNBSP}${w.dayUnit}`);
}

const HOUSE_SUFFIXES = ["quater", "bis", "ter"];
const isDigit = (ch: string | undefined) => ch !== undefined && ch >= "0" && ch <= "9";
const isLetter = (ch: string | undefined) => ch !== undefined && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z"));

function boundary(text: string, index: number): boolean {
  const next = text[index];
  return next === undefined || next === " " || next === "-" || next === "/";
}

function eatHouseToken(text: string, start: number): number {
  let index = start;
  if (index >= text.length || !isDigit(text[index])) return -1;
  while (index < text.length && isDigit(text[index])) index += 1;
  const spaced = text[index] === " " ? index + 1 : index;
  const tail = text.slice(spaced).toLowerCase();
  for (const word of HOUSE_SUFFIXES) {
    if (!tail.startsWith(word)) continue;
    const end = spaced + word.length;
    if (boundary(text, end)) return end;
  }
  if (spaced < text.length && isLetter(text[spaced]) && boundary(text, spaced + 1)) return spaced + 1;
  return index;
}

function isHouseNumber(part: string): boolean {
  const text = part.trim();
  if (!text) return false;
  let end = eatHouseToken(text, 0);
  if (end < 0) return false;
  if (end === text.length) return true;
  if (text[end] !== "-" && text[end] !== "/") return false;
  end += 1;
  if (text[end] === " ") end += 1;
  return eatHouseToken(text, end) === text.length;
}

function addressParts(address: string): string[] {
  return address.split(",").map((part) => part.trim()).filter(Boolean);
}

function joinHouseNumbers(parts: string[]): string[] {
  const joined: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const current = parts[index] ?? "";
    const next = parts[index + 1];
    if (next !== undefined && isHouseNumber(current) && !isHouseNumber(next)) {
      joined.push(`${current} ${next}`);
      index += 1;
    } else {
      joined.push(current);
    }
  }
  return joined;
}

export interface Place {
  name: string;
  detail: string | null;
}

function labelAddress(address: string): Place | null {
  const parts = addressParts(address);
  const first = parts[0];
  if (first === undefined) return null;
  const joined = joinHouseNumbers(parts);
  const second = parts[1];
  const leadingNumber = isHouseNumber(first) && second !== undefined && !isHouseNumber(second);
  const name = leadingNumber ? second : (joined[0] ?? first);
  const detail = (joined[0] === name ? joined.slice(1) : joined).join(", ");
  return { name, detail: detail || null };
}

/** Geofence name first, then the address without its house number. */
export function place(address: string | null | undefined, geofence?: string | null): Place | null {
  const raw = (address ?? "").trim();
  const fence = (geofence ?? "").trim();
  if (fence && raw && fence !== raw) return { name: fence, detail: joinHouseNumbers(addressParts(raw)).join(", ") };
  if (fence) return { name: fence, detail: null };
  if (raw) return labelAddress(raw);
  return null;
}

export function placeName(address: string | null | undefined, geofence?: string | null): string {
  return place(address, geofence)?.name ?? words().unknownPlace;
}

export const fmt = {
  distance: (km: Num) =>
    km === null || km === undefined || !Number.isFinite(km) ? "—" : unit(km, Math.abs(km) < 100 ? 1 : 0, "km"),
  energy: (kwh: Num) => unit(kwh, 1, "kWh"),
  percent: (value: Num) => unit(value, 0, "%"),
  money: (value: Num) => unit(value, 2, "€"),
  power: (kw: Num) => unit(kw, 0, "kW"),
  speed: (kmh: Num) => unit(kmh, 0, "km/h"),
  temperature: (celsius: Num) => unit(celsius, 1, "°C"),
  whPerKm: (value: Num) => unit(value, 0, "Wh/km"),
};
