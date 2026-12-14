import type { Api, Period } from "../api/client.js";
import { href, listRoute } from "./routes.js";
import { remember, remembered } from "../screens/reads.js";

/** The stats periods as the stats page opens them by default (route defaults). */
const STATS: readonly [Period, number][] = [
  ["week", 12],
  ["month", 12],
  ["year", 5],
];

/** How many of the newest trips and charges of the first page get their detail page prefetched. */
export const PREFETCH_DETAILS = 10;

/**
 * After a successful start, reads in the background what the base pages show (first page of the
 * trips and of the charges, the three stats periods, the newest details) and remembers it, so
 * those pages open offline even if they were not visited. Bounded: a handful of requests per car,
 * one car at a time, and never throws. A list the user already loaded further (more pages) is kept.
 */
export async function prefetchBase(api: Api, vehicleIds: readonly number[]): Promise<void> {
  const quiet = async <T>(key: string, work: () => Promise<T>, keepExisting = false): Promise<T | undefined> => {
    if (keepExisting && remembered(api, key) !== undefined) return remembered(api, key) as T;
    try {
      const data = await work();
      remember(api, key, data);
      return data;
    } catch {
      return undefined;
    }
  };
  for (const vehicle of vehicleIds) {
    const drivesKey = `drives:${href(listRoute("drives", vehicle))}`;
    const chargesKey = `charges:${href(listRoute("charges", vehicle))}`;
    const drives = await quiet(drivesKey, () => api.driveList(vehicle, {}), true);
    const charges = await quiet(chargesKey, () => api.chargeList(vehicle, {}), true);
    for (const [period, count] of STATS) {
      await quiet(`stats:${href({ name: "stats", vehicle, period, count })}`, async () => {
        const [series, bins, quality] = await Promise.all([
          api.series(vehicle, period, count),
          api.temperatureBins(vehicle, period, count),
          api.quality(vehicle),
        ]);
        return { buckets: series.buckets, bins, quality };
      });
    }
    for (const row of (drives?.items ?? []).slice(0, PREFETCH_DETAILS)) {
      await quiet(`drive:${String(row.id)}`, () => api.drive(row.id, 600));
    }
    for (const row of (charges?.items ?? []).slice(0, PREFETCH_DETAILS)) {
      await quiet(`charge:${String(row.id)}`, () => api.charge(row.id));
    }
  }
}
