import { changeRequestStateLabel, runStateLabel } from "../lib/labels.ts";
import { Badge } from "./ui/badge.tsx";

const runTones = {
  completed: "good",
  failed: "critical",
  budget_exceeded: "critical",
  running: "accent",
  publishing: "accent",
  retry_wait: "warning",
} as const;

export function RunStateBadge(props: { state: string }) {
  return (
    <Badge tone={runTones[props.state as keyof typeof runTones] ?? "neutral"}>
      {runStateLabel(props.state)}
    </Badge>
  );
}

const changeRequestTones = { opened: "accent", merged: "good" } as const;

export function ChangeRequestStateBadge(props: { state: string | null }) {
  return (
    <Badge
      tone={
        changeRequestTones[props.state as keyof typeof changeRequestTones] ??
        "neutral"
      }
    >
      {changeRequestStateLabel(props.state)}
    </Badge>
  );
}
