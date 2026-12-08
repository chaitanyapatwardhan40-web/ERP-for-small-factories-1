import { defineConfig } from "vitest/config";
import os from "node:os";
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
    // Files a test stores (a PO sent through the portal) go to the temp folder, not the project.
    env: { KITWISE_UPLOAD_DIR: path.join(os.tmpdir(), "kitwise-test-uploads") },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "server-only": path.resolve(import.meta.dirname, "src/lib/__tests__/server-only-stub.ts"),
    },
  },
});
