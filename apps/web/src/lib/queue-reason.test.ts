import { describe, expect, it } from "vitest";
import type { ActiveRuns } from "./api.ts";
import { queueReason } from "./queue-reason.ts";

const waiting = (
  row: Partial<ActiveRuns["waiting"][number]>,
): ActiveRuns["waiting"][number] =>
  ({
    id: 7,
    state: "queued",
    reason: "worker",
    position: 2,
    blockedBy: null,
    ...row,
  }) as ActiveRuns["waiting"][number];

describe("queueReason", () => {
  it("says why a Run waits and its place", () => {
    const queue = { waiting: [waiting({})], running: [] };
    expect(queueReason(queue, { id: 7, state: "queued" })?.text).toBe(
      "Waiting for a worker · Place 2 in the queue",
    );
  });

  it("ignores a queue row older than the Run's own state", () => {
    const queue = { waiting: [waiting({})], running: [] };
    expect(queueReason(queue, { id: 7, state: "running" })).toBeUndefined();
  });

  it("explains a lost worker for a Run that still reads as running", () => {
    const queue = {
      waiting: [
        waiting({ state: "running", reason: "worker_lost", position: null }),
      ],
      running: [],
    };
    expect(queueReason(queue, { id: 7, state: "running" })).toEqual({
      text: "Worker lost, will be picked up again",
      warn: true,
    });
  });
});
