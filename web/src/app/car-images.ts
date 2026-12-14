/**
 * The car renders are kept by the service worker (sw/service-worker.js, cache `tailsa-car-images`)
 * so the car shows offline. They belong to the signed-in account like the rest of the cache, so the
 * shell empties them on sign-out, on a lost session and when another account signs in.
 */
export const CAR_IMAGE_CACHE = "tailsa-car-images";

/** Empties the cached car images. Best effort: no Cache API, or a refused delete, is not an error. */
export async function clearCarImages(): Promise<void> {
  try {
    if (typeof caches !== "undefined") await caches.delete(CAR_IMAGE_CACHE);
  } catch {
    // Nothing to do: the images are only a convenience.
  }
}
