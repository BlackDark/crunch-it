import { describe, expect, it } from "vitest";
import { cost, dateTime, relative } from "./format.ts";

describe("cost", () => {
  it("marks a cost that misses unpriced calls as a lower bound", () => {
    expect(cost(1.2, true)).toBe("≥ $1.20");
    expect(cost(1.2, false)).toBe("$1.20");
  });

  it("calls a cost of only unpriced calls unknown, and a known zero zero", () => {
    expect(cost(0, true)).toBe("No price");
    expect(cost(0, false)).toBe("$0.00");
  });
});

describe("relative", () => {
  const now = new Date("2026-12-11T12:00:00Z");

  it("says how long ago, or just now under a minute", () => {
    expect(relative("2026-12-11T09:00:00Z", now)).toBe("3 hours ago");
    expect(relative("2026-12-11T11:59:30Z", now)).toBe("just now");
  });

  it("never puts a moment in the future", () => {
    expect(relative("2026-12-11T14:00:00Z", now)).toBe("just now");
  });
});

describe("dateTime", () => {
  const now = new Date(2026, 11, 11, 12);

  it("leaves out the year of a moment this year", () => {
    expect(dateTime(new Date(2026, 2, 3, 9, 5), now)).not.toContain("2026");
  });

  it("names the year of a moment in another year", () => {
    expect(dateTime(new Date(2025, 2, 3, 9, 5), now)).toContain("2025");
  });
});
