// @vitest-environment node
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { themes } from "../src/theme/tokens.js";

const publicDir = new URL("../public/", import.meta.url);

interface Manifest {
  name: string;
  short_name: string;
  lang: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
}

const manifest = JSON.parse(readFileSync(new URL("manifest.webmanifest", publicDir), "utf8")) as Manifest;
const iconFile = (src: string) => new URL(src.replace("/app/", ""), publicDir);
const iconFor = (purpose: string) => manifest.icons.find((icon) => icon.purpose === purpose);

/** Decodes an 8-bit RGBA, non-interlaced PNG (what scripts/make-icons.py writes). */
function rgba(file: URL): { width: number; height: number; pixel: (x: number, y: number) => number[] } {
  const png = readFileSync(file);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  expect([png[24], png[25], png[28]]).toEqual([8, 6, 0]);
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") chunks.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * 4;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x] ?? 0;
      const left = x >= 4 ? (out[y * stride + x - 4] ?? 0) : 0;
      const up = y > 0 ? (out[(y - 1) * stride + x] ?? 0) : 0;
      const corner = x >= 4 && y > 0 ? (out[(y - 1) * stride + x - 4] ?? 0) : 0;
      const paeth = () => {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        return a <= b && a <= c ? left : b <= c ? up : corner;
      };
      const predictor = [0, left, up, (left + up) >> 1, paeth()][filter] ?? 0;
      out[y * stride + x] = (value + predictor) & 0xff;
    }
  }
  return { width, height, pixel: (x, y) => [...out.subarray(y * stride + x * 4, y * stride + x * 4 + 4)] };
}

/** Pixels outside the central circle of diameter `ratio` × width that differ from `background`. */
function outsideSafeZone(file: URL, ratio: number, background: (pixel: number[]) => boolean): number {
  const image = rgba(file);
  let count = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const distance = Math.hypot(x + 0.5 - image.width / 2, y + 0.5 - image.height / 2);
      if (distance > (ratio * image.width) / 2 && !background(image.pixel(x, y))) count++;
    }
  }
  return count;
}

interface TwaManifest {
  packageId: string;
  host: string;
  startUrl: string;
  name: string;
  launcherName: string;
  display: string;
  themeColor: string;
  themeColorDark: string;
  backgroundColor: string;
  iconUrl: string;
  maskableIconUrl: string;
  monochromeIconUrl: string;
  webManifestUrl: string;
  signingKey: { path: string; alias: string };
  fingerprints: { name: string; value: string }[];
}

const android = new URL("../android/", import.meta.url);
const twa = JSON.parse(readFileSync(new URL("twa-manifest.json", android), "utf8")) as TwaManifest;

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

  it("has a maskable icon of at least 512 px with the logo inside the central 80 %", () => {
    const maskable = iconFor("maskable");
    expect(maskable).toBeDefined();
    if (maskable === undefined) return;
    expect(Number(maskable.sizes.split("x")[0])).toBeGreaterThanOrEqual(512);
    const [r, g, b] = [0x2f, 0x56, 0xc6];
    expect(outsideSafeZone(iconFile(maskable.src), 0.8, (p) => p[0] === r && p[1] === g && p[2] === b && p[3] === 255)).toBe(0);
  });

  it("has a monochrome icon: one colour on transparent, inside the safe zone", () => {
    const mono = iconFor("monochrome");
    expect(mono).toBeDefined();
    if (mono === undefined) return;
    const file = iconFile(mono.src);
    const image = rgba(file);
    expect(image.width).toBeGreaterThanOrEqual(512);
    expect(outsideSafeZone(file, 0.8, (p) => p[3] === 0)).toBe(0);
    let opaque = 0;
    for (let y = 0; y < image.height; y += 4) {
      for (let x = 0; x < image.width; x += 4) {
        const [red, green, blue, alpha] = image.pixel(x, y);
        if ((alpha ?? 0) > 0) {
          opaque++;
          expect([red, green, blue]).toEqual([255, 255, 255]);
        }
      }
    }
    expect(opaque).toBeGreaterThan(100);
  });

  it("starts on a dark neutral background (no white flash) under a bar the colour of the Tailsa header", () => {
    expect(manifest.background_color).toBe(themes.dark.bg);
    expect(manifest.theme_color).toBe(themes.light.surface);
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain(`<meta name="theme-color" media="(prefers-color-scheme: light)" content="${themes.light.surface}" />`);
    expect(html).toContain(`<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${themes.dark.surface}" />`);
  });

  it("does not register a service worker yet", () => {
    expect(existsSync(new URL("sw.js", publicDir))).toBe(false);
  });
});

describe("Android app (Trusted Web Activity)", () => {
  it("opens /app/ on tsla.b-612.fr as fr.b612.tailsa", () => {
    expect(twa.packageId).toBe("fr.b612.tailsa");
    expect(twa.host).toBe("tsla.b-612.fr");
    expect(twa.startUrl).toBe(manifest.start_url);
    expect(twa.name).toBe(manifest.name);
    expect(twa.launcherName).toBe(manifest.short_name);
    expect(twa.display).toBe(manifest.display);
    expect(twa.webManifestUrl).toBe("https://tsla.b-612.fr/app/manifest.webmanifest");
  });

  it("uses the web manifest colours and icons", () => {
    expect(twa.themeColor.toLowerCase()).toBe(manifest.theme_color);
    expect(twa.themeColorDark.toLowerCase()).toBe(themes.dark.surface);
    expect(twa.backgroundColor.toLowerCase()).toBe(manifest.background_color);
    const url = (purpose?: string) => `https://tsla.b-612.fr${manifest.icons.find((icon) => icon.purpose === purpose && icon.sizes === "512x512")?.src ?? "?"}`;
    expect(twa.iconUrl).toBe(url(undefined));
    expect(twa.maskableIconUrl).toBe(url("maskable"));
    expect(twa.monochromeIconUrl).toBe(url("monochrome"));
  });

  it("names the release certificate the workflow must find in the signed APK", () => {
    expect(twa.fingerprints.map((item) => item.value)).toEqual([
      "E6:C5:0B:97:E5:24:4F:EF:CB:1B:E5:78:E7:A5:E4:00:BD:80:70:C9:B6:DB:54:21:0D:92:FD:7E:45:53:0B:B8",
    ]);
    for (const { value } of twa.fingerprints) expect(value).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    const workflow = readFileSync(new URL("../.github/workflows/android.yml", import.meta.url), "utf8");
    expect(workflow).toContain("android/twa-manifest.json");
    expect(workflow).toContain(`apksigner" verify --print-certs`);
    expect(workflow).not.toMatch(/vars\.ANDROID_/);
  });

  it("keeps the signing key out of the repository", () => {
    expect(twa.signingKey.path.startsWith("/") || twa.signingKey.path.startsWith("$")).toBe(false);
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = `${dir}/${name}`;
        return statSync(path).isDirectory() ? (name === "build" || name === ".gradle" ? [] : walk(path)) : [path];
      });
    const keys = walk(android.pathname).filter((path) => /\.(jks|keystore|p12|pfx)$/i.test(path));
    expect(keys).toEqual([]);
    const ignore = readFileSync(new URL("../.gitignore", import.meta.url), "utf8");
    expect(ignore).toMatch(/\*\.jks/);
    expect(ignore).toMatch(/\*\.keystore/);
  });
});
