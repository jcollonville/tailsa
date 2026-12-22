import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { tokensCss } from "./src/theme/tokens.ts";
import { precacheList } from "./scripts/precache.ts";
import { uiBuildId, versionInfo } from "./scripts/version.ts";

const TOKENS_ID = "virtual:tailsa-tokens.css";
const pkg = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8")) as { version: string };
const revision = versionInfo(pkg.version, process.env["TAILSA_REVISION"]).revision;
const build = uiBuildId(revision);
const emittedVersion = versionInfo(pkg.version, process.env["TAILSA_REVISION"], build);

/** Emits the colour tokens from `src/theme/tokens.ts` as a CSS file. */
function tokens(): Plugin {
  return {
    name: "tailsa-tokens",
    resolveId(id) {
      return id === TOKENS_ID ? `\0${TOKENS_ID}` : undefined;
    },
    load(id) {
      return id === `\0${TOKENS_ID}` ? tokensCss() : undefined;
    },
  };
}

/** Writes dist/version.json: package version, git revision and unique build id. Served with no-cache. */
function version(): Plugin {
  return {
    name: "tailsa-version",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify(emittedVersion)}\n`,
      });
    },
  };
}

/**
 * Emits dist/sw.js from sw/service-worker.js. The cache name carries the package
 * version and the revision, so every release replaces the previous cache, and the precache list
 * names the entry files of this build (see scripts/precache.ts).
 */
function serviceWorker(): Plugin {
  return {
    name: "tailsa-service-worker",
    apply: "build",
    // After Vite has emitted index.html, whose script and stylesheet the worker precaches.
    enforce: "post",
    generateBundle(_options, bundle) {
      const stamp = (revision === "dev" ? build : revision.slice(0, 12)).replace(/[^0-9A-Za-z.-]/g, "");
      const index = bundle["index.html"];
      const html = index?.type === "asset" ? String(index.source) : "";
      const precache = precacheList(html, Object.keys(bundle));
      const template = readFileSync(new URL("sw/service-worker.js", import.meta.url), "utf8");
      const source = template
        .replace('const CACHE = "__TAILSA_CACHE__";', `const CACHE = "tailsa-${pkg.version}-${stamp}";`)
        .replace("/*__TAILSA_PRECACHE__*/ []", JSON.stringify(precache));
      if (source === template || !source.includes(`tailsa-${pkg.version}-${stamp}`)) throw new Error("service worker template not filled");
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

const devServer = process.env["TAILSA_DEV_SERVER"] ?? "http://127.0.0.1:4000";

// Served at the root of the Tailsa origin. The build must not need any inline
// script or style: the image CSP is `script-src 'self'; style-src 'self'` (no nonce).
export default defineConfig({
  base: "/",
  define: {
    __TAILSA_UI_VERSION__: JSON.stringify(pkg.version),
    __TAILSA_UI_REVISION__: JSON.stringify(revision),
    __TAILSA_UI_BUILD__: JSON.stringify(build),
  },
  plugins: [tokens(), version(), serviceWorker()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    // MapLibre (≈1.1 MB) is loaded on demand by the drive and charge maps only.
    chunkSizeWarningLimit: 1200,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  // Same Host-preserving proxy for `npm run dev` and `npm run prod` (preview).
  server: {
    proxy: {
      // Keep the browser Host (e.g. localhost:5174). A string target would set
      // changeOrigin: true, rewrite Host to the backend, and the server would reject
      // POSTs as cross-origin (Origin still points at the Vite page).
      "/api": { target: devServer, changeOrigin: false },
      "/tiles": { target: devServer, changeOrigin: false },
      // Install wizard polls this until the logger leaves setup mode.
      "/healthz": { target: devServer, changeOrigin: false },
    },
  },
  preview: {
    proxy: {
      "/api": { target: devServer, changeOrigin: false },
      "/tiles": { target: devServer, changeOrigin: false },
      "/healthz": { target: devServer, changeOrigin: false },
    },
  },
});
