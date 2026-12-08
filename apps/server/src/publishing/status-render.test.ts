import { describe, expect, it } from "vitest";
import type { Totals } from "./run-cost.ts";
import { formatUsd, renderStatus, type StatusView } from "./status-render.ts";

const commitUrl = (sha: string) =>
  `https://gitlab.example.com/acme/app/-/commit/${sha}`;
const head = "a71d2c0f00000000000000000000000000000000";
const totals = (cost: number, unpriced = false): Totals => ({
  calls: 2,
  input: 1000,
  output: 200,
  cached: 3000,
  cacheWrite: 500,
  cost,
  unpriced,
});

const view = (overrides: Partial<StatusView> = {}): StatusView => ({
  current: {
    number: 2,
    kind: "review",
    state: "completed",
    headSha: head,
    startedAt: new Date("2026-12-08T13:48:00Z"),
    totals: totals(0.02),
  },
  history: [
    {
      number: 1,
      kind: "review",
      state: "completed",
      headSha: "9c4e1f2f00000000000000000000000000000000",
      startedAt: new Date("2026-12-08T13:40:00Z"),
      totals: totals(0.009),
    },
  ],
  review: {
    headSha: head,
    verdict: "requested_changes",
    fixed: 2,
    open: [
      {
        title: "SQL injection",
        severity: "critical",
        path: "tools/stats.py",
        startLine: 20,
        endLine: 20,
        url: "https://gitlab.example.com/acme/app/-/merge_requests/1#note_5",
      },
      {
        title: "Duplicate data",
        severity: "medium",
        path: "tools/stats.py",
        startLine: 16,
        endLine: 21,
      },
    ],
  },
  notices: [],
  simulated: false,
  cost: {
    calls: [
      {
        role: "review",
        model: "claude-sonnet-5-5",
        input: 900,
        output: 150,
        cached: 3000,
        cacheWrite: 500,
        cost: 0.018,
      },
      {
        role: "summary",
        model: "unpriced-model",
        input: 100,
        output: 50,
        cached: 0,
        cacheWrite: 0,
        cost: null,
      },
    ],
    run: totals(0.018, true),
    changeRequest: totals(0.027, true),
  },
  commitUrl,
  ...overrides,
});

const body = (v: StatusView) => renderStatus(v);

describe("renderStatus", () => {
  it("leads with the reviewed commit and the verdict", () => {
    const rendered = body(view());
    expect(rendered.split("\n")[0]).toBe(
      `#### 🦀 crunch-it review · [\`a71d2c0f\`](${commitUrl(head)})`,
    );
    expect(rendered).toContain(
      "> [!warning]\n> 🛑 **Changes requested** · 2 open findings",
    );
  });

  it("lists open Findings by severity icon with a link to their thread", () => {
    const rendered = body(view());
    expect(rendered).toContain(
      "<details><summary>📋 Open findings: 2 · ✅ 2 fixed by the last push</summary>",
    );
    expect(rendered).toContain(
      "| 🔴 | [SQL injection](https://gitlab.example.com/acme/app/-/merge_requests/1#note_5) | `tools/stats.py:20` |",
    );
    expect(rendered).toContain(
      "| 🟡 | Duplicate data | `tools/stats.py:16-21` |",
    );
    expect(rendered).toContain("Threads of fixed findings are resolved.");
  });

  it("says no concerns once nothing is open", () => {
    const rendered = body(
      view({
        review: { headSha: head, verdict: "approved", fixed: 4, open: [] },
      }),
    );
    expect(rendered).toContain(
      "> [!tip]\n> ✅ **No concerns found** · approved",
    );
    expect(rendered).toContain(
      "🎉 No open findings. 4 fixed, threads resolved.",
    );
    expect(rendered).not.toContain("Open findings:");
  });

  it("numbers Runs per Change Request in the history, newest first", () => {
    const rendered = body(view());
    const current = rendered.indexOf(
      "| 2 | 12-08 13:48 | review `a71d2c0f` | ✅ completed |",
    );
    const first = rendered.indexOf(
      "| 1 | 12-08 13:40 | review `9c4e1f2f` | ✅ completed |",
    );
    expect(current).toBeGreaterThan(0);
    expect(first).toBeGreaterThan(current);
  });

  it("shows cache tokens, unpriced calls and lower-bound totals", () => {
    const rendered = body(view());
    expect(rendered).toContain(
      "<details><summary>📊 Run history: 4,700 tokens · ≥ $0.027</summary>",
    );
    expect(rendered).toContain(
      "| review | `claude-sonnet-5-5` | 900 | 150 | 3,000 | 500 | $0.018 |",
    );
    expect(rendered).toContain(
      "| summary | `unpriced-model` | 100 | 50 | 0 | 0 | n/a |",
    );
  });

  it("keeps the last result visible while a new Run reviews", () => {
    const rendered = body(
      view({
        current: {
          number: 3,
          kind: "review",
          state: "running",
          headSha: "276803df00000000000000000000000000000000",
          startedAt: new Date("2026-12-08T13:50:00Z"),
        },
        cost: undefined,
      }),
    );
    expect(rendered).toContain(
      "> [!note]\n> ⏳ Reviewing `276803df` (Run 3, started 13:50 UTC). Below is the result for `a71d2c0f`.",
    );
    expect(rendered).toContain("🛑 **Changes requested**");
    expect(rendered).toContain(
      "| 3 | 12-08 13:50 | review `276803df` | ⏳ running | – | – |",
    );
  });

  it("shows a permanent failure as a caution with the error", () => {
    const rendered = body(
      view({
        current: { ...view().current, state: "failed" },
        failure: { error: "upstream 500", attempt: 3, maxAttempts: 3 },
      }),
    );
    expect(rendered).toContain(
      "> [!caution]\n> ❌ The Review failed after 3 attempts. The previous Verdict stays.",
    );
    expect(rendered).toContain("```\nupstream 500\n```");
  });

  it("puts the walkthrough in a collapsed section without the model's own heading", () => {
    const rendered = body(
      view({ walkthrough: "**Walkthrough**\n\n- Adds a script." }),
    );
    expect(rendered).toContain(
      "<details><summary>🧭 Walkthrough</summary>\n\n- Adds a script.\n\n</details>",
    );
    expect(rendered.match(/Walkthrough/g)).toHaveLength(1);
  });

  it("marks a simulated Review and keeps the marker last", () => {
    const rendered = body(view({ simulated: true }));
    expect(rendered).toContain("🧪 Simulated Review");
    expect(rendered.endsWith("<!-- crunch-it:status -->")).toBe(true);
  });
});

describe("formatUsd", () => {
  it.each([
    [0, "$0.00"],
    [1.234, "$1.23"],
    [0.0123, "$0.012"],
    [0.0004321, "$0.00043"],
  ])("%s -> %s", (cost, expected) => {
    expect(formatUsd(cost)).toBe(expected);
  });
});
