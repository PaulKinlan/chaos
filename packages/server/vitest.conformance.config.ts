import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/conformance/**/*_test.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
