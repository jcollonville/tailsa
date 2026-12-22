import { describe, expect, it } from "vitest";
import { UI_BUILD, isNewerBuild, parseUiBuild } from "./ui-build.js";

describe("UI_BUILD", () => {
  it("reads the Vite stamp of this bundle", () => {
    expect(UI_BUILD).toEqual({ version: "0.1.0", revision: "test", build: "test" });
  });
});

describe("parseUiBuild", () => {
  it("reads a version.json body", () => {
    expect(parseUiBuild({ name: "tailsa-web", version: "0.1.0", revision: "abc", api: 2, build: "abc" })).toEqual({
      version: "0.1.0",
      revision: "abc",
      build: "abc",
    });
  });

  it("falls back to the revision when an older manifest has no build id", () => {
    expect(parseUiBuild({ name: "tailsa-web", version: "0.1.0", revision: "abc", api: 2 })?.build).toBe("abc");
  });

  it("rejects a body that is not a Tailsa web manifest", () => {
    expect(parseUiBuild(null)).toBeNull();
    expect(parseUiBuild({ name: "other", version: "0.1.0", revision: "abc" })).toBeNull();
    expect(parseUiBuild({ name: "tailsa-web", version: "0.1.0" })).toBeNull();
  });
});

describe("isNewerBuild", () => {
  it("compares the unique build id", () => {
    const current = { version: "0.1.0", revision: "aaa", build: "aaa" };
    expect(isNewerBuild(current, { ...current })).toBe(false);
    expect(isNewerBuild(current, { ...current, build: "bbb", revision: "bbb" })).toBe(true);
  });
});
