import { readFileSync } from "node:fs";
import { cspViolations } from "./csp.ts";

const html = readFileSync(new URL("../dist/index.html", import.meta.url), "utf8");
const violations = cspViolations(html);
if (violations.length > 0) {
  console.error(`dist/index.html breaks the server CSP:\n- ${violations.join("\n- ")}`);
  process.exit(1);
}
console.log("dist/index.html: CSP-compatible");
