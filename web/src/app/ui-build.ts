/** Identity of the JavaScript bundle currently running. */
export interface UiBuild {
  version: string;
  revision: string;
  build: string;
}

function defined(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

/** Build stamped into this bundle. Tests replace the Vite defines with `test`. */
export const UI_BUILD: UiBuild = {
  version: defined(typeof __TAILSA_UI_VERSION__ === "undefined" ? undefined : __TAILSA_UI_VERSION__, "0.1.0"),
  revision: defined(typeof __TAILSA_UI_REVISION__ === "undefined" ? undefined : __TAILSA_UI_REVISION__, "dev"),
  build: defined(typeof __TAILSA_UI_BUILD__ === "undefined" ? undefined : __TAILSA_UI_BUILD__, "dev"),
};

/** Reads a `/version.json` body. Older manifests without `build` fall back to `revision`. */
export function parseUiBuild(value: unknown): UiBuild | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record["name"] !== "tailsa-web") return null;
  const version = record["version"];
  const revision = record["revision"];
  if (typeof version !== "string" || version === "" || typeof revision !== "string" || revision === "") return null;
  const build = record["build"];
  return {
    version,
    revision,
    build: typeof build === "string" && build !== "" ? build : revision,
  };
}

export function isNewerBuild(current: UiBuild, remote: UiBuild): boolean {
  return remote.build !== current.build;
}
