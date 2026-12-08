import type { Route } from "./routes.js";
import { href, listRoute } from "./routes.js";

/** Where "back" leads when the history has no earlier Tailsa page, and its label key. */
export interface Parent {
  href: string;
  label: "nav.fleet" | "nav.overview" | "nav.drives" | "nav.charges" | "nav.profile";
}

/**
 * The page above `route` in the app's hierarchy. Lists keep the filters the user last
 * applied (`lastList`, keyed `drives:<id>` or `charges:<id>`). Top-level pages have none.
 */
export function parentOf(route: Route, vehicleCount: number, lastList: ReadonlyMap<string, string>): Parent | null {
  const fleet: Parent | null = vehicleCount > 1 ? { href: href({ name: "home" }), label: "nav.fleet" } : null;
  const profile: Parent = { href: href({ name: "profile" }), label: "nav.profile" };
  const list = (kind: "drives" | "charges", vehicle: number): Parent => ({
    href: lastList.get(`${kind}:${String(vehicle)}`) ?? href(listRoute(kind, vehicle)),
    label: kind === "drives" ? "nav.drives" : "nav.charges",
  });
  switch (route.name) {
    case "drive":
    case "suspects":
      return list("drives", route.vehicle);
    case "charge":
    case "charge-new":
      return list("charges", route.vehicle);
    case "drives":
    case "charges":
    case "stats":
    case "location":
    case "controls":
    case "tyres":
      return { href: href({ name: "overview", vehicle: route.vehicle }), label: "nav.overview" };
    case "connection":
    case "settings":
    case "system":
    case "users":
      return profile;
    case "profile":
      return fleet;
    case "overview":
      return fleet;
    case "missing":
      return fleet ?? { href: "/", label: "nav.overview" };
    case "home":
      return null;
  }
}
