export interface ContractVersion {
  major: number;
  minor: number;
}

/** `info.version` of the logger's OpenAPI document is `<API major>.<API minor>.0`. */
export function parseContractVersion(openapi: string): ContractVersion {
  const doc: unknown = JSON.parse(openapi);
  const version = (doc as { info?: { version?: unknown } } | null)?.info?.version;
  const match = typeof version === "string" ? /^(\d+)\.(\d+)\.\d+$/.exec(version) : null;
  if (match?.[1] === undefined || match[2] === undefined) throw new Error("the OpenAPI document has no usable info.version");
  return { major: Number(match[1]), minor: Number(match[2]) };
}

/** What stops this Tailsa build from running against a logger exposing `logger`'s contract. */
export function contractProblems(logger: ContractVersion, build: ContractVersion): string[] {
  if (logger.major !== build.major) {
    return [`logger API major is ${logger.major}, Tailsa speaks ${build.major}: ship the matching Tailsa (breaking change)`];
  }
  if (logger.minor < build.minor) {
    return [`logger API is ${logger.major}.${logger.minor}, Tailsa needs ${build.major}.${build.minor}: merge and deploy the back first`];
  }
  return [];
}
