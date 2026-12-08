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
const iconFile = (src: string) => new URL(src.replace(/^\//, ""), publicDir);
const iconFor = (purpose: string) => manifest.icons.find((icon) => icon.purpose === purpose);

/** Decodes an 8-bit RGB or RGBA, non-interlaced PNG (what scripts/make-icons.py writes). */
function rgba(file: URL): { width: number; height: number; pixel: (x: number, y: number) => number[] } {
  const png = readFileSync(file);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const channels = png[25] === 2 ? 3 : 4;
  expect(png[24]).toBe(8);
  expect([2, 6]).toContain(png[25]);
  expect(png[28]).toBe(0);
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") chunks.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const bpp = channels;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x] ?? 0;
      const left = x >= bpp ? (out[y * stride + x - bpp] ?? 0) : 0;
      const up = y > 0 ? (out[(y - 1) * stride + x] ?? 0) : 0;
      const corner = x >= bpp && y > 0 ? (out[(y - 1) * stride + x - bpp] ?? 0) : 0;
      const paeth = () => {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        return a <= b && a <= c ? left : b <= c ? up : corner;
      };
      const predictor = [0, left, up, (left + up) >> 1, paeth()][filter] ?? 0;
      out[y * stride + x] = (value + predictor) & 0xff;
    }
  }
  return {
    width,
    height,
    pixel: (x, y) => {
      const p = [...out.subarray(y * stride + x * channels, y * stride + (x + 1) * channels)];
      return channels === 3 ? [...p, 255] : p;
    },
  };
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

const RED = [0xd7, 0x26, 0x2e];

type Image = ReturnType<typeof rgba>;

const corners = (image: Image): [number, number][] => [
  [0, 0],
  [image.width - 1, 0],
  [0, image.height - 1],
  [image.width - 1, image.height - 1],
];

const CHANNEL_TOLERANCE = 12;

/** True for the red background, allowing for rounding in the downscaled PNGs. */
const isRed = (p: number[]): boolean =>
  RED.every((value, i) => Math.abs((p[i] ?? 0) - value) <= CHANNEL_TOLERANCE) && (p[3] ?? 0) >= 255 - CHANNEL_TOLERANCE;

/** Share of pixels covered by the white car stroke (alpha for monochrome icons). */
function carFraction(image: Image): number {
  let car = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const p = image.pixel(x, y);
      if (!isRed(p)) car++;
    }
  }
  return car / (image.width * image.height);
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
  it("is branded Tailsa, in English, installable at the root", () => {
    expect(manifest.name).toBe("Tailsa");
    expect(manifest.short_name).toBe("Tailsa");
    expect(manifest.lang).toBe("en");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  it("lists 192 and 512 px PNG icons, plus a maskable one, that exist", () => {
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith("/icons/")).toBe(true);
      expect(existsSync(iconFile(icon.src))).toBe(true);
    }
  });

  it("has a maskable icon of at least 512 px with the logo inside the central 80 %", () => {
    const maskable = iconFor("maskable");
    expect(maskable).toBeDefined();
    if (maskable === undefined) return;
    expect(Number(maskable.sizes.split("x")[0])).toBeGreaterThanOrEqual(512);
    expect(outsideSafeZone(iconFile(maskable.src), 0.8, isRed)).toBe(0);
    // Jean's maskable drawing keeps the car inside the Android 66 % safe circle.
    expect(outsideSafeZone(iconFile(maskable.src), 0.66, isRed)).toBe(0);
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

  it("starts on the light page background, under a bar the colour of the Tailsa header", () => {
    // One colour only: the light one, as the default `:root` theme and `theme_color`.
    // The Android app picks light or dark itself (res/values-night).
    expect(manifest.background_color).toBe(themes.light.bg);
    expect(manifest.theme_color).toBe(themes.light.surface);
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain(`<meta name="theme-color" media="(prefers-color-scheme: light)" content="${themes.light.surface}" />`);
    expect(html).toContain(`<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${themes.dark.surface}" />`);
  });

  it("uses Jean's car on red #D7262E for the any-purpose icons, full bleed", () => {
    for (const src of ["/icons/icon-192.png", "/icons/icon-512.png"]) {
      const icon = manifest.icons.find((item) => item.src === src);
      expect(icon, src).toBeDefined();
      expect(icon?.purpose ?? "any").toBe("any");
      const image = rgba(iconFile(src));
      expect(`${image.width}x${image.height}`).toBe(icon?.sizes);
      // Full-bleed square: the corners are the red background, not transparent.
      for (const [x, y] of corners(image)) expect(image.pixel(x, y), `${src} (${x}, ${y})`).toEqual([...RED, 255]);
      expect(carFraction(image), src).toBeGreaterThan(0.01);
    }
  });

  it("links a 32 px favicon and a 180 px apple-touch icon drawn from the same large icon", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain('<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />');
    const favicon = rgba(iconFile("/icons/favicon-32.png"));
    expect([favicon.width, favicon.height]).toEqual([32, 32]);
    const apple = rgba(iconFile("/icons/apple-touch-icon.png"));
    expect([apple.width, apple.height]).toEqual([180, 180]);
    for (const image of [favicon, apple]) {
      for (const [x, y] of corners(image)) expect(image.pixel(x, y)).toEqual([...RED, 255]);
    }
  });

  it("does not register a service worker yet", () => {
    expect(existsSync(new URL("sw.js", publicDir))).toBe(false);
  });
});

describe("Android app (Trusted Web Activity)", () => {
  it("opens / on tsla.b-612.fr as fr.b612.tailsa", () => {
    expect(twa.packageId).toBe("fr.b612.tailsa");
    expect(twa.host).toBe("tsla.b-612.fr");
    expect(twa.startUrl).toBe(manifest.start_url);
    expect(twa.name).toBe(manifest.name);
    expect(twa.launcherName).toBe(manifest.short_name);
    expect(twa.display).toBe(manifest.display);
    expect(twa.webManifestUrl).toBe("https://tsla.b-612.fr/manifest.webmanifest");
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

  it("keeps the copy of the web manifest and build.gradle in step with twa-manifest.json", () => {
    const raw = JSON.parse(readFileSync(new URL("app/src/main/res/raw/web_app_manifest.json", android), "utf8")) as Manifest;
    expect(raw.background_color).toBe(manifest.background_color);
    expect(raw.theme_color).toBe(manifest.theme_color);
    const gradle = readFileSync(new URL("app/build.gradle", android), "utf8");
    expect(gradle).toContain(`backgroundColor: '${twa.backgroundColor}'`);
  });

  it("launches on the light background in light mode and the dark one in dark mode", () => {
    const res = new URL("app/src/main/res/", android);
    const color = (dir: string, name: string) =>
      new RegExp(`<color name="${name}">(#[0-9A-Fa-f]{6})</color>`).exec(
        existsSync(new URL(`${dir}/colors.xml`, res)) ? readFileSync(new URL(`${dir}/colors.xml`, res), "utf8") : "",
      )?.[1];
    // Light: resValue from twa-manifest.json; defining it in values/ too would not compile.
    expect(twa.backgroundColor.toLowerCase()).toBe(themes.light.bg);
    expect(color("values", "backgroundColor")).toBeUndefined();
    expect(color("values-night", "backgroundColor")?.toLowerCase()).toBe(themes.dark.bg);

    const app = readFileSync(new URL("app/src/main/AndroidManifest.xml", android), "utf8");
    expect(app).toContain('android:theme="@style/LauncherTheme"');
    expect(app).toContain('android:resource="@color/backgroundColor"');
    const styles = readFileSync(new URL("values/styles.xml", res), "utf8");
    expect(styles).toContain('<style name="LauncherTheme" parent="@android:style/Theme.Translucent.NoTitleBar"');
    const styles31 = readFileSync(new URL("values-v31/styles.xml", res), "utf8");
    expect(styles31).toContain('<style name="LauncherTheme" parent="@android:style/Theme.Translucent.NoTitleBar"');
    expect(styles31).toContain('<item name="android:windowSplashScreenBackground">@color/backgroundColor</item>');
  });

  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 } as const;
  const res = new URL("app/src/main/res/", android);

  it("ships the red car as the legacy launcher icon, the splash image and the store icon", () => {
    const files = [
      ...Object.entries(densities).map(([d, k]) => [`mipmap-${d}/ic_launcher.png`, 48 * k] as const),
      ...Object.entries(densities).map(([d, k]) => [`drawable-${d}/splash.png`, 300 * k] as const),
      ["../../../../store_icon.png", 512] as const,
    ];
    for (const [path, size] of files) {
      const image = rgba(new URL(path, res));
      expect([image.width, image.height], path).toEqual([size, size]);
      // The car drawing is a full square: no rounded corners baked in.
      for (const [x, y] of corners(image)) expect(image.pixel(x, y), `${path} (${x}, ${y})`).toEqual([...RED, 255]);
      expect(carFraction(image), path).toBeGreaterThan(0.01);
    }
  });

  it("uses the 64 % maskable and monochrome drawings for the adaptive icon layers", () => {
    for (const [d, k] of Object.entries(densities)) {
      const maskable = new URL(`mipmap-${d}/ic_maskable.png`, res);
      const image = rgba(maskable);
      // Bubblewrap sizes: 82 dp at mdpi (108 dp layer, minus the 8.5 dp insets and a margin).
      expect([image.width, image.height], d).toEqual([Math.round(82 * k), Math.round(82 * k)]);
      for (const [x, y] of corners(image)) expect(image.pixel(x, y), `${d} (${x}, ${y})`).toEqual([...RED, 255]);
      // Anti-aliased stroke tips may spill a little past the 66 % circle at small densities.
      expect(outsideSafeZone(maskable, 0.68, isRed), d).toBe(0);

      const mono = new URL(`mipmap-${d}/ic_monochrome.png`, res);
      const monoImage = rgba(mono);
      expect([monoImage.width, monoImage.height], d).toEqual([image.width, image.height]);
      expect(outsideSafeZone(mono, 0.68, (p) => (p[3] ?? 0) <= CHANNEL_TOLERANCE), d).toBe(0);
    }
  });

  it("paints the adaptive icon background red, so the 8.5 dp inset shows no white ring", () => {
    const xml = readFileSync(new URL("mipmap-anydpi-v26/ic_launcher.xml", res), "utf8");
    expect(xml).toContain('<item android:drawable="@color/ic_launcher_background" />');
    expect(xml).not.toContain("@android:color/white");
    expect(xml).toContain('android:drawable="@mipmap/ic_maskable"');
    expect(xml).toContain('<foreground android:drawable="@android:color/transparent" />');
    expect(xml).toMatch(/<monochrome>\s*<inset android:drawable="@mipmap\/ic_monochrome"/);
    const colors = readFileSync(new URL("values/colors.xml", res), "utf8");
    expect(colors).toMatch(/<color name="ic_launcher_background">#D7262E<\/color>/i);
  });

  it("documents the hand edits a Bubblewrap regeneration must keep", () => {
    const doc = readFileSync(new URL("../docs/android.md", import.meta.url), "utf8");
    for (const path of ["res/values-night/colors.xml", "res/values/styles.xml", "res/values-v31/styles.xml", "@style/LauncherTheme"]) {
      expect(doc).toContain(path);
    }
  });

  it("names the release certificate the workflow must find in the signed APK", () => {
    expect(twa.fingerprints.map((item) => item.value)).toEqual([
      "E6:C5:0B:97:E5:24:4F:EF:CB:1B:E5:78:E7:A5:E4:00:BD:80:70:C9:B6:DB:54:21:0D:92:FD:7E:45:53:0B:B8",
    ]);
    for (const { value } of twa.fingerprints) expect(value).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    const workflow = readFileSync(new URL("../../.github/workflows/android.yml", import.meta.url), "utf8");
    expect(workflow).toContain("web/android/twa-manifest.json");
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
