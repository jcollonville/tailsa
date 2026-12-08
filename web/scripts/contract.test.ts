// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { API_MINOR, API_VERSION } from "../src/api/version.js";
import { CONTRACT_PATH, contractProblems, parseContractVersion } from "./contract.js";

const doc = (version: string) => JSON.stringify({ openapi: "3.1.0", info: { title: "x", version } });

describe("parseContractVersion", () => {
  it("reads <major>.<minor>.<patch> from info.version", () => {
    expect(parseContractVersion(doc("2.3.0"))).toEqual({ major: 2, minor: 3 });
  });

  it("rejects a document without a usable version", () => {
    expect(() => parseContractVersion(doc("latest"))).toThrow(/info\.version/);
    expect(() => parseContractVersion("{}")).toThrow(/info\.version/);
  });
});

describe("contractProblems", () => {
  const build = { major: 2, minor: 1 };

  it("accepts a logger on the same major with at least the minor Tailsa needs", () => {
    expect(contractProblems({ major: 2, minor: 1 }, build)).toEqual([]);
    expect(contractProblems({ major: 2, minor: 4 }, build)).toEqual([]);
  });

  it("flags a logger on another major", () => {
    expect(contractProblems({ major: 3, minor: 0 }, build)).toEqual([
      "logger API major is 3, Tailsa speaks 2: ship the matching Tailsa (breaking change)",
    ]);
  });

  it("flags a logger older than the minor Tailsa needs: deploy the back first", () => {
    expect(contractProblems({ major: 2, minor: 0 }, build)).toEqual([
      "logger API is 2.0, Tailsa needs 2.1: merge and deploy the back first",
    ]);
  });
});

describe("the contract of this commit (server/openapi.json)", () => {
  it("is the logger's own file: Tailsa keeps no copy", () => {
    expect(existsSync(new URL("../api/openapi.json", import.meta.url))).toBe(false);
    expect(CONTRACT_PATH).toBe(fileURLToPath(new URL("../../server/openapi.json", import.meta.url)));
  });

  it("has the major Tailsa speaks and a minor that covers the one it requires", () => {
    const { major, minor } = parseContractVersion(readFileSync(CONTRACT_PATH, "utf8"));
    expect(major).toBe(API_VERSION);
    expect(minor).toBeGreaterThanOrEqual(API_MINOR);
  });
});
