import { writeFileSync } from "node:fs";

const ref = process.argv[2] ?? "main";
if (!/^[\w./-]{1,100}$/.test(ref)) {
  console.error(`invalid git ref: ${ref}`);
  process.exit(1);
}
const url = `https://raw.githubusercontent.com/jcollonville/tesla-rs/${ref}/server/openapi.json`;
const response = await fetch(url);
if (!response.ok) {
  console.error(`${url}: HTTP ${response.status}`);
  process.exit(1);
}
const text = await response.text();
JSON.parse(text);
writeFileSync(new URL("../api/openapi.json", import.meta.url), text);
console.log(`api/openapi.json updated from tesla-rs ${ref}`);
