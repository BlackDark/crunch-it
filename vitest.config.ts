import { configDefaults, defineConfig } from "vitest/config";
import BalancedSequencer from "./vitest.sequencer.ts";

const slowSuites = ["**/*.gitlab.test.ts", "**/*.isolation.test.ts"];
/** Web tests of Solid's reactivity run against its browser build. */
const browserBuild = "apps/web/src/**/*.solid.test.ts";

export default defineConfig({
  test: {
    globalSetup: [
      "apps/server/src/test-support/drop-stale-databases.ts",
      "apps/server/src/test-support/template-database.ts",
    ],
    sequence: { sequencer: BalancedSequencer },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          exclude: [...configDefaults.exclude, ...slowSuites, browserBuild],
        },
      },
      {
        extends: true,
        resolve: { conditions: ["browser", "development"] },
        ssr: {
          resolve: {
            conditions: ["browser", "development"],
            externalConditions: ["browser", "development"],
          },
        },
        test: { name: "solid", include: [browserBuild] },
      },
    ],
  },
});
