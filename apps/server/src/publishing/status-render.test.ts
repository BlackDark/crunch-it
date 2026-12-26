import { describe, expect, it } from "vitest";
import type { Totals } from "./run-cost.ts";
import {
  formatUsd,
  isPausedAlert,
  pausedAlert,
  renderStatus,
  type StatusView,
} from "./status-render.ts";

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
        purpose: "review",
        fallback: false,
        model: "claude-sonnet-5-5",
        input: 900,
        output: 150,
        cached: 3000,
        cacheWrite: 500,
        cost: 0.018,
      },
      {
        purpose: "walkthrough",
        fallback: true,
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
  it("leads with the paused box while the Change Request is paused", () => {
    const rendered = renderStatus(
      view({ paused: { by: "dana" }, botUsername: "crunch" }),
    );

    const [box, verdict] = rendered.split("\n\n");
    expect(box).toBe(
      "> [!important]\n> Paused by @dana. Pushes do not start a Review; comment `@crunch resume` to turn it back on.",
    );
    expect(isPausedAlert(box ?? "")).toBe(true);
    expect(verdict).toMatch(/^🛑/);
    expect(isPausedAlert(pausedAlert(null))).toBe(true);
    expect(pausedAlert(null)).toBe(
      "> [!important]\n> Paused. Pushes do not start a Review.",
    );
  });

  it("leads with the verdict line, no heading and no box, and puts the commit in the footer", () => {
    const rendered = body(view());
    expect(rendered.split("\n")[0]).toBe(
      "🛑 **Changes requested** · 2 open findings",
    );
    expect(rendered).not.toContain("> [!");
    expect(rendered).not.toContain("####");
    expect(rendered).toContain(
      `<sub>crunch-it · reviewed [\`a71d2c0f\`](${commitUrl(head)}) · prices are estimates</sub>`,
    );
  });

  it("approves with blocking-free open Findings and says so", () => {
    const rendered = body(
      view({
        review: {
          headSha: head,
          verdict: "approved",
          fixed: 0,
          weighed: true,
          open: [
            {
              title: "Naming",
              severity: "low",
              path: "a.ts",
              startLine: 1,
              endLine: 1,
            },
          ],
        },
      }),
    );
    expect(rendered.split("\n")[0]).toBe(
      "✅ **Approved** · 1 open finding below the blocking severity",
    );
  });

  it("leaves the blocking claim out when the Verdict did not weigh every open Finding", () => {
    const rendered = body(
      view({
        review: {
          headSha: head,
          verdict: "approved",
          fixed: 0,
          open: [
            {
              title: "SQL injection",
              severity: "critical",
              path: "a.ts",
              startLine: 1,
              endLine: 1,
            },
          ],
        },
      }),
    );
    expect(rendered.split("\n")[0]).toBe("✅ **Approved** · 1 open finding");
  });

  it("lists open Findings by severity icon with a link to their thread", () => {
    const rendered = body(view());
    expect(rendered).toContain(
      "<details><summary>Open findings: 2 · 2 fixed by the last push</summary>",
    );
    expect(rendered).toContain(
      "| 🔴 | [SQL injection](https://gitlab.example.com/acme/app/-/merge_requests/1#note_5) | `tools/stats.py:20` |",
    );
    expect(rendered).toContain(
      "| 🟡 | Duplicate data | `tools/stats.py:16-21` |",
    );
    expect(rendered).toContain("🚀 Threads of fixed findings are resolved.");
  });

  it("shows a Finding title with brackets, backslashes and Markdown characters as written", () => {
    const rendered = body(
      view({
        review: {
          headSha: head,
          verdict: "requested_changes",
          fixed: 0,
          open: [
            {
              title: "Escape \\] and [x] in a*b*c",
              severity: "high",
              path: "a.ts",
              startLine: 1,
              endLine: 1,
              url: "https://gitlab.example.com/n",
            },
          ],
        },
      }),
    );
    expect(rendered).toContain(
      "| 🟠 | [Escape \\\\\\] and \\[x\\] in a\\*b\\*c](https://gitlab.example.com/n) |",
    );
  });

  it("says no concerns once nothing is open", () => {
    const rendered = body(
      view({
        review: { headSha: head, verdict: "approved", fixed: 4, open: [] },
      }),
    );
    expect(rendered.split("\n")[0]).toBe("✅ **No concerns found** · approved");
    expect(rendered).toContain(
      "🚀 No open findings. 4 fixed by the last push, threads resolved.",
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
      "<details><summary>Run history: 4,700 tokens · ≥ $0.027</summary>",
    );
    expect(rendered).toContain(
      "| review | `claude-sonnet-5-5` | 900 | 150 | 3,000 | 500 | $0.018 |",
    );
    expect(rendered).toContain(
      "| walkthrough | `unpriced-model` (fallback) | 100 | 50 | 0 | 0 | n/a |",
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
      "> [!note]\n> Reviewing `276803df` (Run 3, started 13:50 UTC). Below is the result for `a71d2c0f`.",
    );
    expect(rendered).toContain("🛑 **Changes requested**");
    expect(rendered).toContain(
      "| 3 | 12-08 13:50 | review `276803df` | ⏳ running | – | – |",
    );
  });

  it("shows a permanent failure as a warning with a retry hint and the error collapsed", () => {
    const rendered = body(
      view({
        current: { ...view().current, state: "failed" },
        failure: { error: "upstream 500", attempt: 3, maxAttempts: 3 },
        botUsername: "crunch_bot",
      }),
    );
    expect(rendered.split("\n\n")[0]).toBe(
      "> [!warning]\n> The review failed after 3 attempts. The previous verdict stays. Comment `@crunch_bot review` to try again.",
    );
    expect(rendered).toContain(
      "<details><summary>Error</summary>\n\n```\nupstream 500\n```\n\n</details>",
    );
  });

  it("shows a non-retryable first-attempt failure as permanent, not retrying", () => {
    const rendered = body(
      view({
        current: { ...view().current, state: "failed" },
        failure: {
          error: "invalid model",
          attempt: 1,
          maxAttempts: 3,
          permanent: true,
        },
        botUsername: "crunch_bot",
      }),
    );
    expect(rendered.split("\n\n")[0]).toBe(
      "> [!warning]\n> The review failed. The previous verdict stays. Comment `@crunch_bot review` to try again.",
    );
    expect(rendered).not.toContain("tries again");
  });

  it("shows a failure without its error, such as a Run out of publish attempts, as a warning", () => {
    const rendered = body(
      view({
        current: { ...view().current, state: "failed" },
        review: undefined,
        history: [],
      }),
    );
    expect(rendered.split("\n\n")[0]).toBe(
      "> [!warning]\n> The review failed. The previous verdict stays.",
    );
    expect(rendered).not.toContain("No review published yet.");
  });

  it("boxes a skip with its notice and leaves out empty sections", () => {
    const rendered = body(
      view({
        current: {
          ...view().current,
          number: 1,
          state: "skipped",
          totals: undefined,
        },
        history: [],
        review: undefined,
        cost: undefined,
        notices: ["The change has 24,310 changed lines (limit 20,000)."],
      }),
    );
    expect(rendered).toBe(
      "> [!important]\n> Review skipped.\n> \n> The change has 24,310 changed lines (limit 20,000).\n\n" +
        `<sub>crunch-it · head [\`a71d2c0f\`](${commitUrl(head)})</sub>\n\n<!-- crunch-it:status -->`,
    );
  });

  it("puts the walkthrough in a collapsed section without the model's own heading", () => {
    const rendered = body(
      view({ walkthrough: "**Walkthrough**\n\n- Adds a script." }),
    );
    expect(rendered).toContain(
      "<details><summary>Walkthrough</summary>\n\n- Adds a script.\n\n</details>",
    );
    expect(rendered.match(/Walkthrough/g)).toHaveLength(1);
  });

  describe("Reviewer Guide", () => {
    const guide = {
      effort: 2,
      effortReason: "one new script, no shared code touched",
      risk: "medium" as const,
      riskReason: "writes files | from a user-given path\nanywhere",
      focusFiles: ["scripts/export.py", "scripts/lib.py"],
      tests: "no" as const,
      testsReason: "none for the new script",
    };

    it("renders every row collapsed between the findings and the walkthrough, with effort and risk in the summary", () => {
      const rendered = body(view({ guide, walkthrough: "- Adds a script." }));
      expect(rendered).toContain(
        [
          "<details><summary>Reviewer guide · effort 2/5 · risk 🟡 medium</summary>",
          "",
          "| | |",
          "|---|---|",
          "| ⏱️ **Effort to review** | 2 🔵🔵⚪⚪⚪ simple: one new script, no shared code touched |",
          "| ⚠️ **Risk** | 🟡 medium: writes files \\| from a user-given path anywhere |",
          "| 📂 **Focus files** | `scripts/export.py`, `scripts/lib.py` |",
          "| 🧪 **Tests** | ❌ no: none for the new script |",
          "",
          "</details>",
        ].join("\n"),
      );
      expect(rendered.indexOf("Open findings")).toBeLessThan(
        rendered.indexOf("Reviewer guide"),
      );
      expect(rendered.indexOf("Reviewer guide")).toBeLessThan(
        rendered.indexOf("Walkthrough"),
      );
    });

    it("leaves out a row that is off or that the model did not report", () => {
      const { risk: _, riskReason: __, tests: ___, ...partial } = guide;
      const rendered = body(view({ guide: partial }));
      expect(rendered).toContain(
        "<summary>Reviewer guide · effort 2/5</summary>",
      );
      expect(rendered).toContain("Effort to review");
      expect(rendered).toContain("Focus files");
      expect(rendered).not.toContain("Risk");
      expect(rendered).not.toContain("Tests");
    });

    it("keeps model text inside its cell as plain text and drops the colon of a missing reason", () => {
      const rendered = body(
        view({
          guide: {
            effort: 1,
            risk: "high",
            riskReason: "a \\| b </details> [x](http://e.x)",
            focusFiles: ["odd|name.ts"],
          },
        }),
      );
      expect(rendered).toContain("| 1 🔵⚪⚪⚪⚪ trivial |");
      expect(rendered).toContain(
        "| 🔴 high: a \\\\\\| b \\</details\\> \\[x\\](http://e.x) |",
      );
      expect(rendered).toContain("| 📂 **Focus files** | `odd\\|name.ts` |");
      expect(rendered.match(/<\/details>/g)).toHaveLength(
        rendered.match(/<details>/g)?.length ?? 0,
      );
    });

    it("has no section when every row is off", () => {
      expect(body(view({ guide: {} }))).not.toContain("Reviewer guide");
      expect(body(view())).not.toContain("Reviewer guide");
    });
  });

  it("marks a simulated Review and keeps the marker last", () => {
    const rendered = body(view({ simulated: true }));
    expect(rendered).toContain("Simulated review");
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
