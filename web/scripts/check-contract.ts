import { readFileSync } from "node:fs";
import { API_MINOR, API_VERSION } from "../src/api/version.ts";
import { contractProblems, parseContractVersion } from "./contract.ts";

// Run after `npm run api:sync -- main`: api/openapi.json is then the contract of the latest logger.
const logger = parseContractVersion(readFileSync(new URL("../api/openapi.json", import.meta.url), "utf8"));
const problems = contractProblems(logger, { major: API_VERSION, minor: API_MINOR });
if (problems.length > 0) {
  console.error(`contract: ${problems.join("\n")}`);
  process.exit(1);
}
console.log(`contract: logger API ${logger.major}.${logger.minor} serves Tailsa (API ${API_VERSION}, minor ${API_MINOR} or more)`);
