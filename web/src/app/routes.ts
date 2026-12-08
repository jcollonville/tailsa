import type { Period } from "../api/client.js";

export type Source = "poll" | "stream" | "teslamate" | "manual";
export type Sort = "start" | "distance" | "duration";
export type Suspect = "zero_km" | "no_energy" | "open";

/** Filters of the drive and charge lists, as in the console. `before`/`beforeId` is the keyset cursor. */
export interface ListFilters {
  from: string | null;
  to: string | null;
  source: Source | null;
  sort: Sort;
  suspect: Suspect | null;
  minKm: number | null;
  minS: number | null;
  before: string | null;
  beforeId: number | null;
}

export type ListRoute = { name: "drives" | "charges"; vehicle: number } & ListFilters;

export type Route =
  | { name: "home" }
  | { name: "missing" }
  | { name: "profile" }
  | { name: "settings" }
  | { name: "system" }
  | { name: "users" }
  | { name: "connection"; vehicle: number | null }
  | { name: "overview"; vehicle: number }
  | { name: "location" | "controls" | "tyres"; vehicle: number }
  | ListRoute
  | { name: "drive" | "charge"; vehicle: number; id: number }
  | { name: "suspects" | "charge-new"; vehicle: number }
  | { name: "stats"; vehicle: number; period: Period; count: number };

export const BASE = "/";
const DEFAULT_COUNT: Record<Period, number> = { week: 12, month: 12, year: 5 };
const SOURCES: readonly Source[] = ["poll", "stream", "teslamate", "manual"];
const SORTS: readonly Sort[] = ["start", "distance", "duration"];
const SUSPECTS: readonly Suspect[] = ["zero_km", "no_energy", "open"];

export const NO_FILTERS: ListFilters = {
  from: null,
  to: null,
  source: null,
  sort: "start",
  suspect: null,
  minKm: null,
  minS: null,
  before: null,
  beforeId: null,
};

/** The first page of a list, optionally with some filters. */
export function listRoute(name: "drives" | "charges", vehicle: number, filters: Partial<ListFilters> = {}): ListRoute {
  return { name, vehicle, ...NO_FILTERS, ...filters };
}

function positiveInt(text: string | undefined | null): number | null {
  if (text === undefined || text === null || !/^\d{1,9}$/.test(text)) return null;
  const value = Number(text);
  return value > 0 ? value : null;
}

function positiveNumber(text: string | null): number | null {
  if (text === null || !/^\d{1,6}(\.\d{1,3})?$/.test(text)) return null;
  const value = Number(text);
  return value > 0 ? value : null;
}

function isoDay(text: string | null): string | null {
  if (text === null || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? text : null;
}

function oneOf<T extends string>(text: string | null, values: readonly T[]): T | null {
  return values.find((value) => value === text) ?? null;
}

/** A cursor is an instant (start sort) or a number (distance, duration), as the server gave it. */
function cursor(text: string | null): string | null {
  return text !== null && text.length <= 40 && /^[0-9A-Za-z:.+-]+$/.test(text) ? text : null;
}

function filters(query: URLSearchParams): ListFilters {
  const before = cursor(query.get("before"));
  const beforeId = positiveInt(query.get("before_id"));
  return {
    from: isoDay(query.get("from")),
    to: isoDay(query.get("to")),
    source: oneOf(query.get("source"), SOURCES),
    sort: oneOf(query.get("sort"), SORTS) ?? "start",
    suspect: oneOf(query.get("suspect"), SUSPECTS),
    minKm: positiveNumber(query.get("min_km")),
    minS: positiveInt(query.get("min_s")),
    before: before !== null && beforeId !== null ? before : null,
    beforeId: before !== null ? beforeId : null,
  };
}

export function parseRoute(pathname: string, search: string): Route {
  if (!pathname.startsWith(BASE)) return { name: "missing" };
  const parts = pathname.slice(BASE.length).split("/").filter(Boolean);
  const query = new URLSearchParams(search);
  if (parts.length === 0) return { name: "home" };
  if (
    parts.length === 1 &&
    (parts[0] === "profile" || parts[0] === "settings" || parts[0] === "system" || parts[0] === "users")
  ) {
    return { name: parts[0] };
  }
  // The former security page: its personal part now lives in the profile.
  if (parts.length === 1 && parts[0] === "security") return { name: "profile" };
  if (parts.length === 1 && parts[0] === "connection") return { name: "connection", vehicle: null };
  if (parts[0] !== "v") return { name: "missing" };
  const vehicle = positiveInt(parts[1]);
  if (vehicle === null) return { name: "missing" };
  const section = parts[2];
  if (section === undefined) return parts.length === 2 ? { name: "overview", vehicle } : { name: "missing" };
  if (section === "connection" && parts.length === 3) return { name: "connection", vehicle };
  if ((section === "location" || section === "controls" || section === "tyres") && parts.length === 3) return { name: section, vehicle };
  if (section === "drives" && parts[3] === "suspects" && parts.length === 4) return { name: "suspects", vehicle };
  if (section === "charges" && parts[3] === "new" && parts.length === 4) return { name: "charge-new", vehicle };
  if ((section === "drives" || section === "charges") && parts.length <= 4) {
    if (parts.length === 4) {
      const id = positiveInt(parts[3]);
      if (id === null) return { name: "missing" };
      return { name: section === "drives" ? "drive" : "charge", vehicle, id };
    }
    return { name: section, vehicle, ...filters(query) };
  }
  if (section === "stats" && parts.length === 3) {
    const raw = query.get("period");
    const period: Period = raw === "week" || raw === "year" ? raw : "month";
    const count = positiveInt(query.get("count"));
    return { name: "stats", vehicle, period, count: count !== null && count <= 120 ? count : DEFAULT_COUNT[period] };
  }
  return { name: "missing" };
}

/** Query string of the list filters, also used for the API and the CSV links. */
export function filterQuery(route: ListFilters, cursorToo = true): URLSearchParams {
  const query = new URLSearchParams();
  if (route.from !== null) query.set("from", route.from);
  if (route.to !== null) query.set("to", route.to);
  if (route.source !== null) query.set("source", route.source);
  if (route.minKm !== null) query.set("min_km", String(route.minKm));
  if (route.minS !== null) query.set("min_s", String(route.minS));
  if (route.suspect !== null) query.set("suspect", route.suspect);
  if (route.sort !== "start") query.set("sort", route.sort);
  if (cursorToo && route.before !== null && route.beforeId !== null) {
    query.set("before", route.before);
    query.set("before_id", String(route.beforeId));
  }
  return query;
}

export function href(route: Route): string {
  const v = (vehicle: number) => `${BASE}v/${String(vehicle)}`;
  switch (route.name) {
    case "home":
    case "missing":
      return BASE;
    case "profile":
    case "settings":
    case "system":
    case "users":
      return `${BASE}${route.name}`;
    case "connection":
      return route.vehicle === null ? `${BASE}connection` : `${v(route.vehicle)}/connection`;
    case "overview":
      return v(route.vehicle);
    case "location":
    case "controls":
    case "tyres":
      return `${v(route.vehicle)}/${route.name}`;
    case "drive":
      return `${v(route.vehicle)}/drives/${String(route.id)}`;
    case "charge":
      return `${v(route.vehicle)}/charges/${String(route.id)}`;
    case "suspects":
      return `${v(route.vehicle)}/drives/suspects`;
    case "charge-new":
      return `${v(route.vehicle)}/charges/new`;
    case "drives":
    case "charges": {
      const text = filterQuery(route).toString();
      return `${v(route.vehicle)}/${route.name}${text ? `?${text}` : ""}`;
    }
    case "stats": {
      const query = new URLSearchParams();
      if (route.period !== "month") query.set("period", route.period);
      if (route.count !== DEFAULT_COUNT[route.period]) query.set("count", String(route.count));
      const text = query.toString();
      return `${v(route.vehicle)}/stats${text ? `?${text}` : ""}`;
    }
  }
}
