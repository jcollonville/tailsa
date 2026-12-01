import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { tokensCss } from "./src/theme/tokens.ts";
import { versionInfo } from "./scripts/version.ts";

const TOKENS_ID = "virtual:tailsa-tokens.css";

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

/** Writes dist/version.json, which the server reports in /api/v1/info. */
function version(): Plugin {
  return {
    name: "tailsa-version",
    apply: "build",
    generateBundle() {
      const pkg = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8")) as { version: string };
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify(versionInfo(pkg.version, process.env["TAILSA_REVISION"]))}\n`,
      });
    },
  };
}

const devServer = process.env["TAILSA_DEV_SERVER"] ?? "http://127.0.0.1:4000";

// Served by the tesla-rs server under /app. The build must not need any inline
// script or style: the server CSP is `script-src 'self' 'nonce-…'; style-src 'self'`.
export default defineConfig({
  base: "/app/",
  plugins: [tokens(), version()],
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
  server: {
    proxy: {
      "/api": devServer,
      "/tiles": devServer,
    },
  },
});
