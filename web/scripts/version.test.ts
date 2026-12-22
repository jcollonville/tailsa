// @vitest-environment node
import { describe, expect, it } from "vitest";
import { uiBuildId, versionInfo } from "./version.ts";

describe("versionInfo", () => {
  it("uses TAILSA_REVISION when it is a git sha", () => {
    expect(versionInfo("0.1.0", "0123456789abcdef0123456789abcdef01234567")).toEqual({
      name: "tailsa-web",
      version: "0.1.0",
      revision: "0123456789abcdef0123456789abcdef01234567",
      api: 2,
      build: "0123456789abcdef0123456789abcdef01234567",
    });
  });

  it("falls back to 'dev' for a missing or odd revision", () => {
    expect(versionInfo("0.1.0", undefined).revision).toBe("dev");
    expect(versionInfo("0.1.0", "<script>").revision).toBe("dev");
  });

  it("records a unique build id so two 'dev' builds can still be told apart", () => {
    expect(versionInfo("0.1.0", undefined, "dev-1").build).toBe("dev-1");
    expect(uiBuildId("0123456789abcdef0123456789abcdef01234567")).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(uiBuildId("dev", 1_700_000_000_000)).toBe("dev-1700000000000");
  });
});
