import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type RunSnapshot, runSnapshotSchema } from "@crunch-it/core";

const snapshotFile = "snapshot.json";

export function writeSnapshot(snapshotDir: string, snapshot: RunSnapshot) {
  writeFileSync(join(snapshotDir, snapshotFile), JSON.stringify(snapshot), {
    mode: 0o640,
  });
}

export function readSnapshot(snapshotDir: string): RunSnapshot {
  return runSnapshotSchema.parse(
    JSON.parse(readFileSync(join(snapshotDir, snapshotFile), "utf8")),
  );
}
