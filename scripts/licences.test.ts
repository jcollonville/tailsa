// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);

describe("third-party notices", () => {
  it("ships the ISC notice of the Lucide icons copied into src/components/icons.ts", () => {
    const licence = new URL("LICENSE-LUCIDE", root);
    expect(existsSync(licence)).toBe(true);
    expect(readFileSync(licence, "utf8")).toContain("ISC License");
    expect(readFileSync(new URL("src/components/icons.ts", root), "utf8")).toContain("LICENSE-LUCIDE");
    expect(readFileSync(new URL("README.md", root), "utf8")).toContain("LICENSE-LUCIDE");
  });
});
