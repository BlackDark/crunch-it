import {
  codeBlock,
  findingTitle,
  type ReviewerGuide,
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
  /** Set when the Run will not retry even though attempts remain. */
  permanent?: boolean;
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
  /** Earlier Findings in changed files this Review judged still open. */
  judgedOpen?: number;
  /** Open Findings no Review judged since their file changed. */
  unjudged?: number;
  /** Every open Finding is one the Verdict weighed, so an approval can vouch for their severity. */
  weighed?: boolean;
};

export type StatusView = {
  current: RunLine;
  /** Earlier Runs, newest first. */
  history: RunLine[];
  review?: ReviewSummary;
  walkthrough?: string;
  guide?: ReviewerGuide;
  notices: string[];
  simulated: boolean;
  cost?: RunCost;
  /** Set when the Run failed; the last attempt makes it permanent. */
  failure?: RunFailure;
  /** Builds a link to a commit on the Forge. */
  commitUrl: (sha: string) => string;
  /** For the retry hint after a permanent failure. */
  botUsername?: string;
  /** Set while the Change Request is paused: who paused it, when known. */
  paused?: { by: string | null };
};

const errorLimit = 500;
const shortSha = (sha: string) => sha.slice(0, 8);

type Alert = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

const alert = (kind: Alert, text: string) =>
  `> [!${kind.toLowerCase()}]\n> ${text.split("\n").join("\n> ")}`;

const busy: Record<string, string> = {
  running: "Reviewing",
  publishing: "Publishing the review of",
  retry_wait: "Retrying the review of",
  publish_retry: "Publishing again the review of",
};

const ended: Record<string, [Alert, string]> = {
  superseded: ["NOTE", "Superseded by a newer push."],
  cancelled: ["NOTE", "Cancelled."],
  skipped: ["IMPORTANT", "Review skipped."],
  budget_exceeded: ["WARNING", "Stopped: the Run went over its budget."],
  failed: ["WARNING", "The review failed. The previous verdict stays."],
  merged: ["NOTE", "Merge request merged."],
  closed: ["NOTE", "Merge request closed."],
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

const code = (text: string) => `\`${text.replaceAll("`", "")}\``;

function details(summary: string, body: string[]) {
  return `<details><summary>${summary}</summary>\n\n${body.join("\n")}\n\n</details>`;
}

const findingCount = (n: number) =>
  n === 1 ? "1 open finding" : `${n} open findings`;

function verdictLine(review: ReviewSummary) {
  const open = review.open.length;
  switch (review.verdict) {
    case "requested_changes":
      return `🛑 **Changes requested** · ${findingCount(open)}`;
    case "approved":
      if (open === 0) return "✅ **No concerns found** · approved";
      return review.weighed
        ? `✅ **Approved** · ${findingCount(open)} below the blocking severity`
        : `✅ **Approved** · ${findingCount(open)}`;
    default:
      return open === 0
        ? "✅ **No concerns found**"
        : `👀 **Reviewed** · ${findingCount(open)}`;
  }
}

export const footerPrefix = "<sub>crunch-it";

function footer(view: StatusView) {
  const reviewed = view.review?.headSha;
  const sha = reviewed ?? view.current.headSha;
  const commit = sha
    ? ` · ${reviewed ? "reviewed" : "head"} [${code(shortSha(sha))}](${view.commitUrl(sha)})`
    : "";
  const prices = view.cost?.changeRequest.calls
    ? " · prices are estimates"
    : "";
  return `${footerPrefix}${commit}${prices}</sub>`;
}

function location(finding: OpenFinding) {
  const lines =
    finding.startLine === finding.endLine
      ? `${finding.startLine}`
      : `${finding.startLine}-${finding.endLine}`;
  return code(`${finding.path}:${lines}`);
}

function findingsSection(review: ReviewSummary) {
  const fixed = `${review.fixed} fixed by the last push`;
  if (review.open.length === 0)
    return review.fixed > 0
      ? `🚀 No open findings. ${fixed}, threads resolved.`
      : "No open findings.";
  const summary = `Open findings: ${review.open.length}${review.fixed > 0 ? ` · ${fixed}` : ""}`;
  const rows = review.open.map((finding) => {
    const title = findingTitle(finding.title);
    const link = finding.url ? `[${title}](${finding.url})` : title;
    return `| ${severityIcon(finding.severity)} | ${link} | ${location(finding)} |`;
  });
  const body = ["| | Finding | Where |", "|---|---|---|", ...rows];
  if (review.fixed > 0)
    body.push("", "🚀 Threads of fixed findings are resolved.");
  if (review.judgedOpen)
    body.push(
      "",
      `🔎 Checked against the last push and not fixed yet: ${review.judgedOpen}.`,
    );
  if (review.unjudged)
    body.push(
      "",
      `⚠️ Not checked since their file changed: ${review.unjudged}. A \`full review\` command checks again.`,
    );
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

function failureAlert(failure: RunFailure, retryHint: string) {
  const error = details("Error", [
    codeBlock(failure.error.slice(0, errorLimit)),
  ]);
  const permanent =
    failure.permanent === true || failure.attempt >= failure.maxAttempts;
  const text = !permanent
    ? `Attempt ${failure.attempt} of ${failure.maxAttempts} failed. The Run tries again.`
    : failure.attempt === 1
      ? `The review failed. The previous verdict stays.${retryHint}`
      : `The review failed after ${failure.attempt} attempts. The previous verdict stays.${retryHint}`;
  return [alert("WARNING", text), error];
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

export const historySummaryPrefix = "<details><summary>Run history";

/** The Run history: one row per Run, the Change Request's totals, and the current Run's model calls. */
export function historySection(
  view: Pick<StatusView, "current" | "history" | "cost">,
) {
  const runs = [view.current, ...view.history];
  const changeRequest = view.cost?.changeRequest;
  const summary = changeRequest?.calls
    ? `Run history: ${count(tokenCount(changeRequest))} tokens · ${total(changeRequest)}`
    : "Run history";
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
      "| Purpose | Model | Input | Output | Cache read | Cache write | Cost |",
      "|---|---|---|---|---|---|---|",
      ...view.cost.calls.map(
        (call) =>
          `| ${call.purpose} | ${code(call.model)}${call.fallback ? " (fallback)" : ""} | ${count(call.input)} | ${count(call.output)} | ${count(call.cached)} | ${count(call.cacheWrite)} | ${call.cost === null ? "n/a" : formatUsd(call.cost)} |`,
      ),
    );
  return details(summary, body);
}

const effortWords = [
  "trivial",
  "simple",
  "moderate",
  "complex",
  "very complex",
];
const riskIcons = { low: "🟢", medium: "🟡", high: "🔴" };
const testIcons = { yes: "✅", partly: "🟡", no: "❌" };

/** A model-written reason after its level, shown as plain text in one table cell. */
const reason = (text: string | undefined) => {
  const shown = text === undefined ? "" : findingTitle(text);
  return shown === "" ? "" : `: ${shown}`;
};

const pathCell = (path: string) =>
  code(path.replace(/\s+/g, " ").replaceAll("|", "\\|"));

function guideRows(guide: ReviewerGuide) {
  const rows: string[] = [];
  if (guide.effort !== undefined) {
    const dots = "🔵".repeat(guide.effort) + "⚪".repeat(5 - guide.effort);
    rows.push(
      `| ⏱️ **Effort to review** | ${guide.effort} ${dots} ${effortWords[guide.effort - 1]}${reason(guide.effortReason)} |`,
    );
  }
  if (guide.risk !== undefined)
    rows.push(
      `| ⚠️ **Risk** | ${riskIcons[guide.risk]} ${guide.risk}${reason(guide.riskReason)} |`,
    );
  if (guide.focusFiles?.length)
    rows.push(
      `| 📂 **Focus files** | ${guide.focusFiles.map(pathCell).join(", ")} |`,
    );
  if (guide.tests !== undefined)
    rows.push(
      `| 🧪 **Tests** | ${testIcons[guide.tests]} ${guide.tests}${reason(guide.testsReason)} |`,
    );
  return rows;
}

/** Collapsed, with effort and risk in the summary so the guide helps while closed. */
function guideSection(guide: ReviewerGuide) {
  const rows = guideRows(guide);
  if (rows.length === 0) return undefined;
  const summary = [
    "Reviewer guide",
    ...(guide.effort !== undefined ? [`effort ${guide.effort}/5`] : []),
    ...(guide.risk !== undefined
      ? [`risk ${riskIcons[guide.risk]} ${guide.risk}`]
      : []),
  ].join(" · ");
  return details(summary, ["| | |", "|---|---|", ...rows]);
}

const walkthroughHeading =
  /^\s*(#{1,6}\s*)?(\*\*)?walkthrough:?(\*\*)?:?\s*\n+/i;

/** Drops a "Walkthrough" heading the model wrote despite the prompt; the details summary already names it. */
function withoutHeading(text: string) {
  return text.replace(walkthroughHeading, "").trim();
}

const pausedLead = "Paused";

/**
 * The box at the top of the Status Comment while the Change Request is
 * paused; `syncPausedBox` finds it by its first line.
 */
export function pausedAlert(by: string | null, botUsername?: string) {
  const who = by ? ` by @${by}` : "";
  const resume = botUsername
    ? `; comment \`@${botUsername} resume\` to turn it back on`
    : "";
  return alert(
    "IMPORTANT",
    `${pausedLead}${who}. Pushes do not start a Review${resume}.`,
  );
}

/** Whether a rendered segment is the paused box. */
export const isPausedAlert = (segment: string) =>
  segment.startsWith(`> [!important]\n> ${pausedLead}`);

/** The Status Comment: alerts, verdict, open Findings, Reviewer Guide, walkthrough, Run history and a footer. */
export function renderStatus(view: StatusView) {
  const segments: string[] = [];
  if (view.paused) segments.push(pausedAlert(view.paused.by, view.botUsername));
  if (view.simulated)
    segments.push(
      alert(
        "IMPORTANT",
        "Simulated review: a scenario model wrote it, not a real one.",
      ),
    );
  const busyNote = busyAlert(view);
  if (busyNote) segments.push(busyNote);
  const retryHint = view.botUsername
    ? ` Comment \`@${view.botUsername} review\` to try again.`
    : "";
  if (view.failure) segments.push(...failureAlert(view.failure, retryHint));
  const end = view.failure ? undefined : ended[view.current.state];
  const notices = [...(end ? [end[1]] : []), ...view.notices];
  if (notices.length > 0)
    segments.push(alert(end?.[0] ?? "IMPORTANT", notices.join("\n\n")));
  if (view.review) {
    segments.push(verdictLine(view.review), findingsSection(view.review));
  } else if (!busyNote && !view.failure && notices.length === 0) {
    segments.push("No review published yet.");
  }
  const guide = view.guide && guideSection(view.guide);
  if (guide) segments.push(guide);
  const walkthrough = view.walkthrough && withoutHeading(view.walkthrough);
  if (walkthrough) segments.push(details("Walkthrough", [walkthrough]));
  if (view.review || view.history.length > 0 || view.cost?.calls.length)
    segments.push(historySection(view));
  segments.push(footer(view));
  return renderNote({ segments, marker: statusMarker });
}
