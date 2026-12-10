import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: { "@": path.join(here, "src") },
    dedupe: ["react", "react-dom", "@meshsdk/core", "@contracts-library/meshjs"],
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    // The ADELANTO_DATA_DIR of a store test is a temporary directory.
    pool: "forks",
  },
});
