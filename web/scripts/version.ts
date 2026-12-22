import { API_VERSION } from "../src/api/version.ts";

export interface VersionInfo {
  name: "tailsa-web";
  version: string;
  revision: string;
  api: number;
  /** Unique id of this build: the git sha, or `dev-<timestamp>` when the revision is unknown. */
  build: string;
}

export function versionInfo(version: string, revision: string | undefined, build?: string): VersionInfo {
  const clean = revision !== undefined && /^[0-9a-f]{7,40}$/.test(revision) ? revision : "dev";
  const stamp = build !== undefined && build !== "" ? build : clean;
  return { name: "tailsa-web", version, revision: clean, api: API_VERSION, build: stamp };
}

/** Stamp baked into the bundle, `version.json` and compared by the running app. */
export function uiBuildId(revision: string, now: number = Date.now()): string {
  return revision === "dev" ? `dev-${String(now)}` : revision;
}
