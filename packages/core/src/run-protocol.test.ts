import { describe, expect, it } from "vitest";
import { learningProposalSchema } from "./run-protocol.ts";

describe("learningProposalSchema", () => {
  it("takes trimmed rule text and rejects a NUL character, which Postgres cannot store", () => {
    expect(
      learningProposalSchema.parse({ findingId: "3", text: "  A rule.  " }),
    ).toEqual({ findingId: "3", text: "A rule." });
    expect(
      learningProposalSchema.safeParse({
        findingId: "3",
        text: "A \u0000 rule.",
      }).success,
    ).toBe(false);
  });
});
