import { describe, expect, it } from "vitest";
import { cacheReadShare } from "./api.ts";

describe("cacheReadShare", () => {
  it("counts cache reads against input, cache reads and cache writes, not output", () => {
    expect(
      cacheReadShare({
        tokens_input: 100,
        tokens_cache_read: 600,
        tokens_cache_write: 300,
      }),
    ).toBe(0.6);
  });

  it("has no share without input-side tokens", () => {
    expect(
      cacheReadShare({
        tokens_input: 0,
        tokens_cache_read: 0,
        tokens_cache_write: 0,
      }),
    ).toBe(undefined);
  });
});
