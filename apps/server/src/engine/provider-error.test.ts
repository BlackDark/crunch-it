import { describe, expect, it } from "vitest";
import { endpointOf } from "./execution.ts";
import { providerStatus } from "./provider-error.ts";

describe("provider errors", () => {
  it.each([
    ['400: {"type":"error"}', 400],
    ["401 Unauthorized", 401],
    ["OpenAI API error (400): bad request", 400],
    ["Mistral error (404): model not found", 404],
    ["fetch failed", undefined],
    ["request took 400 ms", undefined],
  ])("reads the status of %j", (error, status) => {
    expect(providerStatus(error)).toBe(status);
  });

  it("tells endpoints apart by URL or provider name, and by key variable", () => {
    const named = (provider: string, apiKeyEnv: string) =>
      ({ provider, model: "m", apiKeyEnv }) as Parameters<typeof endpointOf>[0];
    expect(endpointOf(named("anthropic", "KEY_A"))).not.toEqual(
      endpointOf(named("deepseek", "KEY_A")),
    );
    expect(endpointOf(named("anthropic", "KEY_A"))).toEqual(
      endpointOf(named("anthropic", "KEY_A")),
    );
    expect(endpointOf(named("anthropic", "KEY_A"))).not.toEqual(
      endpointOf(named("anthropic", "KEY_B")),
    );
  });
});
