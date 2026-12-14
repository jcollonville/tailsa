/**
 * Reads made while a full refresh runs go to the network, never to an HTTP cache: the API client
 * sends them with `cache: "no-store"`. The in-memory and device caches only ever seed what is shown;
 * a refresh always asks the server.
 */
let depth = 0;

export function freshReads(): boolean {
  return depth > 0;
}

export async function withFreshReads<T>(work: () => Promise<T>): Promise<T> {
  depth += 1;
  try {
    return await work();
  } finally {
    depth -= 1;
  }
}
