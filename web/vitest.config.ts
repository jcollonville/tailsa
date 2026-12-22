import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    __TAILSA_UI_VERSION__: JSON.stringify("0.1.0"),
    __TAILSA_UI_REVISION__: JSON.stringify("test"),
    __TAILSA_UI_BUILD__: JSON.stringify("test"),
  },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    setupFiles: ["src/test/setup.ts"],
  },
});
