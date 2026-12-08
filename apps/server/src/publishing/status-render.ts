import {
  codeBlock,
  renderNote,
  type Severity,
  severityIcon,
  statusMarker,
  type Verdict,
} from "@crunch-it/core";
import type { RunCost, Tokens, Totals } from "./run-cost.ts";

export type RunLine = {
  /** 1 for the Change Request's first Run, counting every Run that started. */
  number: number;
  kind: string;
  state: string;
  headSha: string | null;
  startedAt: Date | null;
  totals?: Totals;
};

export type RunFailure = {
  error: string;
  attempt: number;
  maxAttempts: number;
};

export type OpenFinding = {
  title: string;
  severity: Severity;
  path: string;
  startLine: number;
  endLine: number;
  /** The Finding's thread on the Forge, when it has one. */
  url?: string;
};

/** The outcome of the newest published Review. */
export type ReviewSummary = {
  headSha: string;
  verdict?: Verdict;
  open: OpenFinding[];
  /** Findings this Review found fixed, whose threads it resolved. */
  fixed: number;
};

export type StatusView = {
  current: RunLine;
  /** Earlier Runs, newest first. */
  history: RunLine[];
  review?: ReviewSummary;
  walkthrough?: string;
  notices: string[];
  simulated: boolean;
  cost?: RunCost;
  /** Set when the Run failed; the last attempt makes it permanent. */
  failure?: RunFailure;
  /** Builds a link to a commit on the Forge. */
  commitUrl: (sha: string) => string;
};

const errorLimit = 500;
const shortSha = (sha: string) => sha.slice(0, 8);

type Alert = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

const alert = (kind: Alert, text: string) =>
  `> [!${kind.toLowerCase()}]\n> ${text.split("\n").join("\n> ")}`;

const busy: Record<string, string> = {
  running: "⏳ Reviewing",
  publishing: "📤 Publishing the Review of",
  retry_wait: "🔁 Retrying the Review of",
  publish_retry: "🔁 Publishing again the Review of",
};

const ended: Record<string, [Alert, string]> = {
  superseded: ["NOTE", "⏭️ Superseded by a newer push."],
  cancelled: ["NOTE", "⏹️ Cancelled."],
  skipped: ["IMPORTANT", "⏸️ Skipped."],
  budget_exceeded: ["CAUTION", "💸 Stopped: budget exceeded."],
  merged: ["NOTE", "🎉 Merge request merged."],
  closed: ["NOTE", "🚪 Merge request closed."],
};

const runStates: Record<string, string> = {
  queued: "⏳ queued",
  retry_wait: "🔁 retrying",
  running: "⏳ running",
  publishing: "📤 publishing",
  publish_retry: "🔁 publishing",
  completed: "✅ completed",
  superseded: "⏭️ superseded",
  cancelled: "⏹️ cancelled",
  failed: "❌ failed",
  budget_exceeded: "💸 budget exceeded",
  skipped: "⏸️ skipped",
  merged: "🎉 merged",
  closed: "🚪 closed",
};

const runKinds: Record<string, string> = {
  review: "review",
  full_review: "full review",
  reply: "reply",
  cleanup: "cleanup",
};

const count = (n: number) => n.toLocaleString("en-US");

/** Two decimals, or as many as show one significant digit of a small amount. */
export function formatUsd(cost: number) {
  if (cost <= 0) return "$0.00";
  const places = Math.max(2, 1 - Math.floor(Math.log10(cost)));
  return `$${cost.toFixed(places)}`;
}

const total = (t: Totals) => `${t.unpriced ? "≥ " : "≈ "}${formatUsd(t.cost)}`;

const tokenCount = (t: Tokens) => t.input + t.output + t.cached + t.cacheWrite;

const cell = (text: string) =>
  text.replace(/\s+/g, " ").replaceAll("|", "\\|").trim();

const code = (text: string) => `\`${text.replaceAll("`", "")}\``;

function details(summary: string, body: string[]) {
  return `<details><summary>${summary}</summary>\n\n${body.join("\n")}\n\n</details>`;
}

function headline(view: StatusView) {
  const sha = view.review?.headSha ?? view.current.headSha;
  const commit = sha
    ? ` · [${code(shortSha(sha))}](${view.commitUrl(sha)})`
    : "";
  return `#### 🦀 crunch-it review${commit}`;
}

function verdictAlert(review: ReviewSummary) {
  const open = review.open.length;
  const findings = open === 1 ? "1 open finding" : `${open} open findings`;
  switch (review.verdict) {
    case "requested_changes":
      return alert("WARNING", `🛑 **Changes requested** · ${findings}`);
    case "approved":
      return alert("TIP", "✅ **No concerns found** · approved");
    default:
      return open === 0
        ? alert("TIP", "✅ **No concerns found**")
        : alert("NOTE", `👀 **Needs review** · ${findings}`);
  }
}

function location(finding: OpenFinding) {
  const lines =
    finding.startLine === finding.endLine
      ? `${finding.startLine}`
      : `${finding.startLine}-${finding.endLine}`;
  return code(`${finding.path}:${lines}`);
}

function findingsSection(review: ReviewSummary) {
  const fixed = review.fixed === 1 ? "1 fixed" : `${review.fixed} fixed`;
  if (review.open.length === 0)
    return review.fixed > 0
      ? `🎉 No open findings. ${fixed}, threads resolved.`
      : "🎉 No open findings.";
  const summary = `📋 Open findings: ${review.open.length}${review.fixed > 0 ? ` · ✅ ${fixed} by the last push` : ""}`;
  const rows = review.open.map((finding) => {
    const title = cell(finding.title).replace(/[[\]]/g, "\\$&");
    const link = finding.url ? `[${title}](${finding.url})` : title;
    return `| ${severityIcon(finding.severity)} | ${link} | ${location(finding)} |`;
  });
  const body = ["| | Finding | Where |", "|---|---|---|", ...rows];
  if (review.fixed > 0)
    body.push("", "Threads of fixed findings are resolved.");
  return details(summary, body);
}

function busyAlert(view: StatusView) {
  const label = busy[view.current.state];
  if (!label) return undefined;
  const sha = view.current.headSha;
  const target = sha ? ` ${code(shortSha(sha))}` : " the latest push";
  const since = view.current.startedAt
    ? ` (Run ${view.current.number}, started ${utcTime(view.current.startedAt)} UTC)`
    : ` (Run ${view.current.number})`;
  const result = view.review
    ? ` Below is the result for ${code(shortSha(view.review.headSha))}.`
    : "";
  return alert("NOTE", `${label}${target}${since}.${result}`);
}

function failureAlert(failure: RunFailure) {
  const error = codeBlock(failure.error.slice(0, errorLimit));
  if (failure.attempt < failure.maxAttempts)
    return [
      alert(
        "WARNING",
        `⚠️ Attempt ${failure.attempt} of ${failure.maxAttempts} failed; the Run tries again.`,
      ),
      error,
    ];
  return [
    alert(
      "CAUTION",
      `❌ The Review failed after ${failure.attempt} attempts. The previous Verdict stays.`,
    ),
    error,
  ];
}

function utcTime(date: Date) {
  return date.toISOString().slice(11, 16);
}

function utcStamp(date: Date | null) {
  return date ? date.toISOString().slice(5, 16).replace("T", " ") : "–";
}

function historyRow(run: RunLine) {
  const sha = run.headSha ? ` ${code(shortSha(run.headSha))}` : "";
  const tokens = run.totals?.calls ? count(tokenCount(run.totals)) : "–";
  const cost = run.totals?.calls ? total(run.totals) : "–";
  return `| ${run.number} | ${utcStamp(run.startedAt)} | ${runKinds[run.kind] ?? run.kind}${sha} | ${runStates[run.state] ?? run.state} | ${tokens} | ${cost} |`;
}

function historySection(view: StatusView) {
  const runs = [view.current, ...view.history];
  const changeRequest = view.cost?.changeRequest;
  const summary = changeRequest?.calls
    ? `📊 Run history: ${count(tokenCount(changeRequest))} tokens · ${total(changeRequest)}`
    : "📊 Run history";
  const body = [
    "| Run | When (UTC) | Command | State | Tokens | Cost |",
    "|---|---|---|---|---|---|",
    ...runs.map(historyRow),
  ];
  if (changeRequest?.calls)
    body.push(
      `| | | **Total** | | **${count(tokenCount(changeRequest))}** | **${total(changeRequest)}** |`,
    );
  if (view.cost && view.cost.calls.length > 0)
    body.push(
      "",
      `Run ${view.current.number} model calls:`,
      "",
      "| Role | Model | Input | Output | Cache read | Cache write | Cost |",
      "|---|---|---|---|---|---|---|",
      ...view.cost.calls.map(
        (call) =>
          `| ${call.role} | ${code(call.model)} | ${count(call.input)} | ${count(call.output)} | ${count(call.cached)} | ${count(call.cacheWrite)} | ${call.cost === null ? "n/a" : formatUsd(call.cost)} |`,
      ),
    );
  body.push("", "Prices from the host price table. Estimate, not an invoice.");
  return details(summary, body);
}

const walkthroughHeading =
  /^\s*(#{1,6}\s*)?(\*\*)?walkthrough:?(\*\*)?:?\s*\n+/i;

/** Drops a "Walkthrough" heading the model wrote despite the prompt; the details summary already names it. */
function withoutHeading(text: string) {
  return text.replace(walkthroughHeading, "").trim();
}

/** The Status Comment: verdict, open Findings, walkthrough and Run history. */
export function renderStatus(view: StatusView) {
  const segments = [headline(view)];
  if (view.simulated)
    segments.push(
      alert(
        "IMPORTANT",
        "🧪 Simulated Review: a scenario model wrote it, not a real one.",
      ),
    );
  const busyNote = busyAlert(view);
  if (busyNote) segments.push(busyNote);
  if (view.failure) segments.push(...failureAlert(view.failure));
  const end = ended[view.current.state];
  if (end) segments.push(alert(...end));
  if (view.notices.length > 0)
    segments.push(
      alert("IMPORTANT", view.notices.map((n) => `ℹ️ ${n}`).join("\n\n")),
    );
  if (view.review) {
    segments.push(verdictAlert(view.review), findingsSection(view.review));
  } else if (!busyNote && !view.failure && !end) {
    segments.push("No Review published yet.");
  }
  const walkthrough = view.walkthrough && withoutHeading(view.walkthrough);
  if (walkthrough) segments.push(details("🧭 Walkthrough", [walkthrough]));
  segments.push(historySection(view));
  return renderNote({ segments, marker: statusMarker });
}
