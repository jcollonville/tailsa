// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const publicDir = new URL("../public/", import.meta.url);

interface Manifest {
  name: string;
  short_name: string;
  lang: string;
  start_url: string;
  scope: string;
  display: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
}

const manifest = JSON.parse(readFileSync(new URL("manifest.webmanifest", publicDir), "utf8")) as Manifest;

describe("PWA manifest", () => {
  it("is branded Tailsa, in French, installable under /app/", () => {
    expect(manifest.name).toBe("Tailsa");
    expect(manifest.short_name).toBe("Tailsa");
    expect(manifest.lang).toBe("fr");
    expect(manifest.start_url).toBe("/app/");
    expect(manifest.scope).toBe("/app/");
    expect(manifest.display).toBe("standalone");
  });

  it("lists 192 and 512 px PNG icons, plus a maskable one, that exist", () => {
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith("/app/")).toBe(true);
      expect(existsSync(new URL(icon.src.replace("/app/", ""), publicDir))).toBe(true);
    }
  });

  it("does not register a service worker yet", () => {
    expect(existsSync(new URL("sw.js", publicDir))).toBe(false);
  });
});
