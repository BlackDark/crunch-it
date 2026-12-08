import { describe, expect, it } from "vitest";
import { verdict } from "./index.ts";

const policy = {
  requestChangesAt: "high",
  canRequestChanges: true,
  mayApprove: true,
} as const;

describe("verdict", () => {
  it("requests changes for an open Finding at the configured severity or above", () => {
    expect(verdict({ ...policy, open: ["low", "high"] })).toBe(
      "requested_changes",
    );
    expect(verdict({ ...policy, open: ["critical"] })).toBe(
      "requested_changes",
    );
  });

  it("approves when every open Finding is below the configured severity", () => {
    expect(verdict({ ...policy, open: ["medium", "nit"] })).toBe("approved");
    expect(
      verdict({ ...policy, requestChangesAt: "medium", open: ["medium"] }),
    ).toBe("requested_changes");
    expect(
      verdict({ ...policy, requestChangesAt: "critical", open: ["high"] }),
    ).toBe("approved");
  });

  it("only reviews below the threshold when approval is not allowed", () => {
    expect(
      verdict({ ...policy, mayApprove: false, open: ["medium", "nit"] }),
    ).toBe("reviewed");
  });

  it("reviews instead of requesting changes where the Forge cannot", () => {
    expect(
      verdict({ ...policy, canRequestChanges: false, open: ["critical"] }),
    ).toBe("reviewed");
  });

  it("approves only when approval is allowed", () => {
    expect(verdict({ ...policy, open: [] })).toBe("approved");
    expect(verdict({ ...policy, mayApprove: false, open: [] })).toBe(
      "reviewed",
    );
  });

  it("never approves past a blocking Finding, even where the Forge cannot request changes", () => {
    expect(
      verdict({ ...policy, canRequestChanges: false, open: ["critical"] }),
    ).toBe("reviewed");
  });
});
