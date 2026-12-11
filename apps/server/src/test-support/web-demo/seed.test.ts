import { describe, expect, it } from "vitest";
import { runStart } from "./seed.ts";

describe("runStart", () => {
  const midnight = Date.UTC(2026, 11, 11);

  it("ends today's Runs before now, even just after midnight", () => {
    const now = new Date(midnight + 10_000);
    for (const roll of [0, 0.5, 0.999]) {
      const start = runStart(midnight, now, 0, roll);
      expect(start.getTime() + 240_000).toBeLessThan(now.getTime());
    }
  });

  it("spreads today's Runs over the day so far", () => {
    const now = new Date(midnight + 6 * 3_600_000);
    expect(runStart(midnight, now, 0, 0).getTime()).toBe(midnight);
    expect(runStart(midnight, now, 0, 0.999).getTime()).toBeLessThan(
      now.getTime() - 240_000,
    );
  });
});
