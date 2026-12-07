import { type Severity, severities } from "./run-protocol.ts";

export type Verdict = "requested_changes" | "reviewed" | "approved";

export type VerdictPolicy = {
  /** Severities of the Findings that stay open after the Review. */
  open: Severity[];
  requestChangesAt: Severity;
  /** Whether the instance and tier let the Bot User request changes. */
  canRequestChanges: boolean;
  /** Approval is enabled and the Change Request is neither from a fork nor by an author below Developer. */
  mayApprove: boolean;
};

const rank = (severity: Severity) => severities.indexOf(severity);

export function verdict(policy: VerdictPolicy): Verdict {
  const blocking = policy.open.some(
    (severity) => rank(severity) <= rank(policy.requestChangesAt),
  );
  if (blocking && policy.canRequestChanges) return "requested_changes";
  if (policy.open.length === 0 && policy.mayApprove) return "approved";
  return "reviewed";
}
