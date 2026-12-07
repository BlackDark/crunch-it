import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.isolation.test.ts"],
    exclude: ["**/node_modules/**"],
    globalSetup: ["apps/server/src/test-support/isolation/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 600_000,
  },
});
