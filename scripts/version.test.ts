// @vitest-environment node
import { describe, expect, it } from "vitest";
import { versionInfo } from "./version.ts";

describe("versionInfo", () => {
  it("uses TAILSA_REVISION when it is a git sha", () => {
    expect(versionInfo("0.1.0", "0123456789abcdef0123456789abcdef01234567")).toEqual({
      name: "tailsa-web",
      version: "0.1.0",
      revision: "0123456789abcdef0123456789abcdef01234567",
      api: 1,
    });
  });

  it("falls back to 'dev' for a missing or odd revision", () => {
    expect(versionInfo("0.1.0", undefined).revision).toBe("dev");
    expect(versionInfo("0.1.0", "<script>").revision).toBe("dev");
  });
});
