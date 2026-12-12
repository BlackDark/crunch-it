export type GitlabTier = "free" | "premium" | "ultimate" | "unknown";

export type GitlabCapabilities = {
  tier: GitlabTier;
  positionlessDrafts: boolean;
  /** `bulk_publish` takes `reviewer_state` from 19.1 on (docs/gitlab-behaviour.md). */
  requestChanges: boolean;
};

const knownTiers = new Set<GitlabTier>(["free", "premium", "ultimate"]);

function atLeast(version: string | null, major: number, minor: number) {
  const match = /^(\d+)\.(\d+)/.exec(version ?? "");
  if (!match) return false;
  const [actualMajor, actualMinor] = [Number(match[1]), Number(match[2])];
  return actualMajor > major || (actualMajor === major && actualMinor >= minor);
}

/**
 * Interprets the raw version and `GET /metadata` that onboarding stored. An
 * unknown value degrades to the most conservative behaviour.
 */
export function gitlabCapabilities(
  version: string | null,
  metadata: unknown,
): GitlabCapabilities {
  const plan =
    typeof metadata === "object" && metadata !== null && "plan" in metadata
      ? metadata.plan
      : undefined;
  const tier =
    typeof plan === "string" && knownTiers.has(plan as GitlabTier)
      ? (plan as GitlabTier)
      : "unknown";
  return {
    tier,
    positionlessDrafts: atLeast(version, 18, 6),
    requestChanges: atLeast(version, 19, 1),
  };
}
