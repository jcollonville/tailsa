/** The part of a MapLibre rendered feature that the label needs. */
export type RoadFeature = {
  sourceLayer?: string | undefined;
  properties: { class?: unknown; ref?: unknown; name?: unknown } | null | undefined;
};

/** Longest label a chip can show. */
const MAX_LENGTH = 24;

/** Road classes of the OpenMapTiles `transportation` layer, most important first. */
const RANK = ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "unclassified", "residential", "living_street", "service", "pedestrian"];

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const first = value.split(";")[0]?.trim() ?? "";
  return first !== "" && first.length <= MAX_LENGTH ? first : null;
}

/**
 * The label the basemap itself prints for the road under the car: its number (`D 935`) or, if it
 * has none, its name. Read from the tiles' own features, never invented; `null` when no named
 * road is under the position.
 */
export function roadLabel(features: readonly RoadFeature[]): string | null {
  const roads = features
    .filter((feature) => feature.sourceLayer === "transportation")
    .map((feature) => {
      const kind = feature.properties?.class;
      const rank = typeof kind === "string" ? RANK.indexOf(kind) : -1;
      return { rank, label: text(feature.properties?.ref) ?? text(feature.properties?.name) };
    })
    .filter((road): road is { rank: number; label: string } => road.rank >= 0 && road.label !== null);
  roads.sort((a, b) => a.rank - b.rank);
  return roads[0]?.label ?? null;
}
