import { API_VERSION } from "../src/api/version.ts";

export interface VersionInfo {
  name: "tailsa-web";
  version: string;
  revision: string;
  api: number;
}

export function versionInfo(version: string, revision: string | undefined): VersionInfo {
  const clean = revision !== undefined && /^[0-9a-f]{7,40}$/.test(revision) ? revision : "dev";
  return { name: "tailsa-web", version, revision: clean, api: API_VERSION };
}
