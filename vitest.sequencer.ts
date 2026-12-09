import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** Where CI restores the `results.json` each shard saved on main. */
export const durationsDir = ".vitest-durations";

type Results = {
  projects?: Record<string, { files?: Record<string, { duration?: number }> }>;
};

const testCall = /^\s*(it|test)(\.\w+)*\(/gm;

function testCount(source: string) {
  return source.match(testCall)?.length ?? 0;
}

async function savedDurations(root: string) {
  const durations = new Map<string, number>();
  const dirs = await readdir(join(root, durationsDir)).catch(() => []);
  for (const dir of dirs) {
    const file = join(root, durationsDir, dir, "results.json");
    const results: Results = JSON.parse(
      await readFile(file, "utf8").catch(() => "{}"),
    );
    for (const project of Object.values(results.projects ?? {}))
      for (const [path, { duration }] of Object.entries(project.files ?? {}))
        if (duration !== undefined) durations.set(path, duration);
  }
  return durations;
}

/**
 * Splits files across shards by their last known duration instead of by
 * count, so one shard does not get all the slow files. Files without a
 * duration count as the median known one. Without any durations, as for the
 * GitLab suite, which never runs on main, a file weighs its number of tests.
 */
export default class BalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { config } = this.ctx;
    const shard = config.shard;
    if (!shard) return files;
    const root = config.root;
    const durations = await savedDurations(root);
    const specs = await Promise.all(
      files.map(async (spec) => {
        const path = relative(root, spec.moduleId);
        const cached = this.ctx.cache.getTestSpecificationResult(spec);
        return {
          spec,
          path,
          duration: durations.get(path) ?? cached?.duration,
          tests: testCount(await readFile(spec.moduleId, "utf8")),
        };
      }),
    );
    const known = specs
      .flatMap((s) => (s.duration === undefined ? [] : [s.duration]))
      .sort((a, b) => a - b);
    const median = known[Math.floor(known.length / 2)];
    const weighted = specs.map((s) => ({
      ...s,
      weight: s.duration ?? median ?? s.tests,
    }));
    weighted.sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : 1));
    const loads = Array<number>(shard.count).fill(0);
    const mine: TestSpecification[] = [];
    for (const file of weighted) {
      const lightest = loads.indexOf(Math.min(...loads));
      loads[lightest] = (loads[lightest] ?? 0) + file.weight;
      if (lightest === shard.index - 1) mine.push(file.spec);
    }
    return mine;
  }
}
