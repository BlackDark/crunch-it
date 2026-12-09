import { defineConfig } from "vitest/config";
import BalancedSequencer from "./vitest.sequencer.ts";

export default defineConfig({
  test: {
    include: ["**/*.gitlab.test.ts"],
    exclude: ["**/node_modules/**"],
    globalSetup: [
      "apps/server/src/test-support/template-database.ts",
      "apps/server/src/test-support/gitlab/global-setup.ts",
    ],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 600_000,
    sequence: { sequencer: BalancedSequencer },
  },
});
