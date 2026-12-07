import { defineConfig } from "vitest/config";
import path from "node:path";

// Servers and the database both keep UTC, so "today" is the same day for the
// app and for column defaults. Tests use the same clock; on a machine west of
// UTC in the evening the two would otherwise disagree about the date.
process.env.TZ = "UTC";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // PGlite instances are per test file; keep them sequential to stay light.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
});
