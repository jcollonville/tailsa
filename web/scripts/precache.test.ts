// @vitest-environment node
import { describe, expect, it } from "vitest";
import { precacheList } from "./precache.js";

const html = `<!doctype html><html><head>
<script src="/text-size.js"></script>
<script type="module" crossorigin src="/assets/index-AAA.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-BBB.css">
<link rel="icon" href="/icons/favicon-32.png" />
</head><body><tailsa-app></tailsa-app></body></html>`;

const files = [
  "index.html",
  "assets/index-AAA.js",
  "assets/index-BBB.css",
  "assets/maplibre-gl-CCC.js",
  "assets/maplibre-gl-worker-DDD.js",
  "assets/geist-latin-wght-normal-EEE.woff2",
  "assets/geist-latin-ext-wght-normal-FFF.woff2",
  "assets/geist-cyrillic-wght-normal-GGG.woff2",
];

describe("precacheList", () => {
  it("lists the entry script and stylesheet the shell loads", () => {
    expect(precacheList(html, files)).toEqual(expect.arrayContaining(["/assets/index-AAA.js", "/assets/index-BBB.css"]));
  });

  it("adds the Latin fonts, which every page of the app uses", () => {
    expect(precacheList(html, files)).toContain("/assets/geist-latin-wght-normal-EEE.woff2");
  });

  it("leaves out the map (loaded on demand), the other scripts' subsets and files the page does not load", () => {
    const list = precacheList(html, files);
    expect(list.some((name) => name.includes("maplibre"))).toBe(false);
    expect(list.some((name) => name.includes("cyrillic"))).toBe(false);
    expect(list.some((name) => name.includes("latin-ext"))).toBe(false);
  });

  it("only lists files that were emitted, once each, sorted", () => {
    const page = html + '<script src="/assets/gone-ZZZ.js"></script><script src="/assets/index-AAA.js"></script>';
    const list = precacheList(page, files);
    expect(list).not.toContain("/assets/gone-ZZZ.js");
    expect(list).toEqual([...new Set(list)].sort());
  });
});
