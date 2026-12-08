/** API major version this build of Tailsa speaks. The server reports its own in /api/v1/info. */
export const API_VERSION = 2;

/**
 * Oldest additive revision (`api_minor` in /api/v1/info) of that major this build works with.
 * Raise it in the same change that starts using a route or field added by a newer minor;
 * the logger carrying it must then be deployed first. Never above the minor of `server/openapi.json` (same commit).
 */
export const API_MINOR = 0;
