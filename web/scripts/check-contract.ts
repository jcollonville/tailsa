import { readFileSync } from "node:fs";
import { API_MINOR, API_VERSION } from "../src/api/version.ts";
import { CONTRACT_PATH, contractProblems, parseContractVersion } from "./contract.ts";

// The logger of the same commit: server/openapi.json.
const logger = parseContractVersion(readFileSync(CONTRACT_PATH, "utf8"));
const problems = contractProblems(logger, { major: API_VERSION, minor: API_MINOR });
if (problems.length > 0) {
  console.error(`contract: ${problems.join("\n")}`);
  process.exit(1);
}
console.log(`contract: logger API ${logger.major}.${logger.minor} serves Tailsa (API ${API_VERSION}, minor ${API_MINOR} or more)`);
