import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["apps/server/src/test-support/drop-stale-databases.ts"],
    exclude: [
      ...configDefaults.exclude,
      "**/*.gitlab.test.ts",
      "**/*.isolation.test.ts",
    ],
  },
});
