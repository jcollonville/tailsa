import type { Period } from "../api/client.js";

export type Route =
  | { name: "home" }
  | { name: "missing" }
  | { name: "overview"; vehicle: number }
  | { name: "drives" | "charges"; vehicle: number; page: number; from: string | null; to: string | null }
  | { name: "drive" | "charge"; vehicle: number; id: number }
  | { name: "stats"; vehicle: number; period: Period; count: number };

export const BASE = "/app/";
const DEFAULT_COUNT: Record<Period, number> = { week: 12, month: 12, year: 5 };

function positiveInt(text: string | undefined | null): number | null {
  if (text === undefined || text === null || !/^\d{1,9}$/.test(text)) return null;
  const value = Number(text);
  return value > 0 ? value : null;
}

function isoDay(text: string | null): string | null {
  if (text === null || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? text : null;
}

export function parseRoute(pathname: string, search: string): Route {
  if (!pathname.startsWith(BASE)) return pathname === "/app" ? { name: "home" } : { name: "missing" };
  const parts = pathname.slice(BASE.length).split("/").filter(Boolean);
  const query = new URLSearchParams(search);
  if (parts.length === 0) return { name: "home" };
  if (parts[0] !== "v") return { name: "missing" };
  const vehicle = positiveInt(parts[1]);
  if (vehicle === null) return { name: "missing" };
  const section = parts[2];
  if (section === undefined) return parts.length === 2 ? { name: "overview", vehicle } : { name: "missing" };
  if ((section === "drives" || section === "charges") && parts.length <= 4) {
    if (parts.length === 4) {
      const id = positiveInt(parts[3]);
      if (id === null) return { name: "missing" };
      return { name: section === "drives" ? "drive" : "charge", vehicle, id };
    }
    return {
      name: section,
      vehicle,
      page: positiveInt(query.get("page")) ?? 1,
      from: isoDay(query.get("from")),
      to: isoDay(query.get("to")),
    };
  }
  if (section === "stats" && parts.length === 3) {
    const raw = query.get("period");
    const period: Period = raw === "week" || raw === "year" ? raw : "month";
    const count = positiveInt(query.get("count"));
    return { name: "stats", vehicle, period, count: count !== null && count <= 120 ? count : DEFAULT_COUNT[period] };
  }
  return { name: "missing" };
}

export function href(route: Route): string {
  switch (route.name) {
    case "home":
    case "missing":
      return BASE;
    case "overview":
      return `${BASE}v/${route.vehicle}`;
    case "drive":
      return `${BASE}v/${route.vehicle}/drives/${route.id}`;
    case "charge":
      return `${BASE}v/${route.vehicle}/charges/${route.id}`;
    case "drives":
    case "charges": {
      const query = new URLSearchParams();
      if (route.page > 1) query.set("page", String(route.page));
      if (route.from !== null) query.set("from", route.from);
      if (route.to !== null) query.set("to", route.to);
      const text = query.toString();
      return `${BASE}v/${route.vehicle}/${route.name}${text ? `?${text}` : ""}`;
    }
    case "stats": {
      const query = new URLSearchParams();
      if (route.period !== "month") query.set("period", route.period);
      if (route.count !== DEFAULT_COUNT[route.period]) query.set("count", String(route.count));
      const text = query.toString();
      return `${BASE}v/${route.vehicle}/stats${text ? `?${text}` : ""}`;
    }
  }
}
