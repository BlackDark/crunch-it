import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { gitlabCapabilities } from "../forge/capabilities.ts";
import { gitlabClient } from "../forge/gitlab.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import type { ForgeContext } from "./forge-context.ts";
import { stageReview } from "./publish-run.ts";
import { runCost } from "./run-cost.ts";
import { syncRunHistory, updateStatusComment } from "./status-comment.ts";

const botUserId = 20;
const head = "a71d2c0f00000000000000000000000000000000";

/** A GitLab that holds the notes of one merge request in memory. */
function fakeGitlab() {
  const notes: { id: number; body: string; author: { id: number } }[] = [];
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    });
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const noteId = /\/notes\/(\d+)$/.exec(url.pathname)?.[1];
    if (method === "POST") {
      const { body } = JSON.parse(String(init?.body));
      const note = { id: notes.length + 1, body, author: { id: botUserId } };
      notes.push(note);
      return json(note, 201);
    }
    if (method === "PUT" && noteId) {
      const note = notes.find((n) => n.id === Number(noteId));
      if (!note) return json({}, 404);
      note.body = JSON.parse(String(init?.body)).body;
      return json(note);
    }
    if (noteId) {
      const note = notes.find((n) => n.id === Number(noteId));
      return note ? json(note) : json({}, 404);
    }
    return json(notes);
  };
  return { notes, send };
}

async function setup() {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const { projectId } = await seedProject(sql, { botUserId });
  const [changeRequest] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid, head_sha, state)
    values (${projectId}, 7, ${head}, 'opened') returning id`;
  const changeRequestId = Number(changeRequest?.id);
  const gitlab = fakeGitlab();
  const context: ForgeContext = {
    forge: gitlabClient("https://gitlab.example.com", "token", {
      fetch: gitlab.send,
    }),
    projectId: 8,
    iid: 7,
    botUserId,
    capabilities: gitlabCapabilities("19.6.2", {}),
    projectRowId: projectId,
    baseUrl: "https://gitlab.example.com",
    token: "token",
    botUsername: "bot",
    projectPath: "acme/app",
    defaultBranch: "main",
    statusCommentId: null,
  };

  async function run(
    state: string,
    startedMinutesAgo: number | null,
    plan?: object,
    stopReason: string | null = null,
    kind = "review",
  ) {
    const [row] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, head_sha, not_before,
        max_wait_at, started_at, plan, stop_reason)
      values (${changeRequestId}, 'group/app', ${kind}, ${state}, ${head}, now(), now(),
        ${startedMinutesAgo === null ? null : sql`now() - ${`${startedMinutesAgo} minutes`}::interval`},
        ${plan ? sql.json(plan as never) : null}, ${stopReason})
      returning id`;
    return Number(row?.id);
  }

  async function finding(
    title: string,
    severity: string,
    noteId: number,
    runId: number,
  ) {
    await sql`
      insert into finding (change_request_id, first_run_id, severity, title,
        category, message, path, start_line, end_line, side, state, note_id)
      values (${changeRequestId}, ${runId}, ${severity}, ${title}, 'bug', 'm',
        'src/app.ts', 3, 4, 'new', 'open', ${noteId})`;
  }

  return { sql, context, gitlab, changeRequestId, run, finding };
}

describe("updateStatusComment", () => {
  it("numbers Runs per Change Request, counts noticed skips but not silent ones, and shows the Review a Run just published", async () => {
    const s = await setup();
    await s.run("skipped", 40, undefined, "draft");
    await s.run("skipped", 30, undefined, "size_cap");
    await s.run("failed", 20);
    const plan = {
      kind: "review",
      headSha: head,
      verdict: "requested_changes",
      resolve: [{ findingId: "1", discussionId: "d" }],
    };
    const publishing = await s.run("publishing", 5, plan);
    await s.finding("Off-by-one", "high", 41, publishing);
    await s.finding("SQL injection", "critical", 40, publishing);
    await s.run("queued", null);

    const written = await updateStatusComment(s.sql, s.context, {
      changeRequestId: s.changeRequestId,
      create: true,
      current: {
        id: publishing,
        kind: "review",
        state: "completed",
        headSha: head,
      },
      notices: [],
      simulated: false,
    });

    expect(written.ok).toBe(true);
    const body = s.gitlab.notes[0]?.body ?? "";
    expect(body).toContain("🛑 **Changes requested** · 2 open findings");
    expect(body).toContain("Open findings: 2 · 1 fixed by the last push");
    const critical = body.indexOf(
      "| 🔴 | [SQL injection](https://gitlab.example.com/acme/app/-/merge_requests/7#note_40) | `src/app.ts:3-4` |",
    );
    const high = body.indexOf("| 🟠 | [Off-by-one]");
    expect(critical).toBeGreaterThan(0);
    expect(high).toBeGreaterThan(critical);
    expect(body).toMatch(
      /\| 3 \| [^|]+\| review `a71d2c0f` \| ✅ completed \|/,
    );
    expect(body).toMatch(/\| 2 \| [^|]+\| review `a71d2c0f` \| ❌ failed \|/);
    expect(body).toMatch(
      /\| 1 \| [^|]+\| review `a71d2c0f` \| [^|]*skipped \|/,
    );
    expect(body).not.toMatch(/\| 4 \|/);
    expect(body).not.toContain("queued");
  });

  it("calls the open Findings below the blocking severity only when the approval weighed each of them", async () => {
    const s = await setup();
    const earlier = await s.run("completed", 30);
    await s.finding("Naming", "low", 40, earlier);
    const [naming] = await s.sql<
      { id: string }[]
    >`select id::text from finding`;
    const approved = await s.run("completed", 20, {
      kind: "review",
      headSha: head,
      verdict: "approved",
      resolve: [],
      weighed: [naming?.id],
    });
    const write = () =>
      updateStatusComment(s.sql, s.context, {
        changeRequestId: s.changeRequestId,
        create: true,
        current: {
          id: approved,
          kind: "review",
          state: "completed",
          headSha: head,
        },
        notices: [],
        simulated: false,
      });

    await write();
    expect(s.gitlab.notes[0]?.body).toContain(
      "✅ **Approved** · 1 open finding below the blocking severity",
    );

    // A human reopened a critical Finding of the earlier Run after the approval.
    await s.finding("SQL injection", "critical", 41, earlier);
    await write();
    expect(s.gitlab.notes[0]?.body).toContain(
      "✅ **Approved** · 2 open findings\n",
    );
  });

  it("says how many of the earlier Findings it was asked about the Review judged still open, and how many no Review judged yet", async () => {
    const s = await setup();
    const earlier = await s.run("completed", 30);
    await s.finding("Judged", "low", 40, earlier);
    await s.finding("Not judged", "low", 41, earlier);
    await s.finding("Elsewhere", "low", 42, earlier);
    const [judged = "", unjudged = ""] = (
      await s.sql<{ id: string }[]>`
        select id::text from finding where title in ('Judged', 'Not judged')
        order by id`
    ).map((row) => row.id);
    const review = async (
      ask: string[],
      resolutions: { findingId: string; status: "open" }[],
    ) => {
      const id = await s.run("publishing", 5);
      const plan = await s.sql.begin((tx) =>
        stageReview(tx, { id, changeRequestId: s.changeRequestId } as never, {
          headSha: head,
          targetBranch: "main",
          diffs: [],
          judge: { ask: ask.map((id) => ({ id })) as never, takenBack: [] },
          policy: undefined,
          findings: [],
          select: (findings) => findings,
          resolutions,
          walkthrough: undefined,
          guide: undefined,
          effortLabels: false,
        }),
      );
      await s.sql`
        update run set state = 'completed', plan = ${s.sql.json(plan as never)}
        where id = ${id}`;
      await updateStatusComment(s.sql, s.context, {
        changeRequestId: s.changeRequestId,
        create: true,
        current: { id, kind: "review", state: "completed", headSha: head },
        notices: [],
        simulated: false,
      });
      return s.gitlab.notes[0]?.body ?? "";
    };

    const first = await review(
      [judged, unjudged],
      [{ findingId: judged, status: "open" }],
    );
    expect(first).toContain("not fixed yet: 1.");
    expect(first).toContain("Not checked since their file changed: 1.");

    // A Review that reads no code keeps the warning.
    expect(await review([], [])).toContain(
      "Not checked since their file changed: 1.",
    );
  });

  it("counts the threads it resolved, not the fixes it planned", async () => {
    const s = await setup();
    const completed = await s.run("completed", 5, {
      kind: "review",
      headSha: head,
      verdict: "requested_changes",
      resolve: [
        { findingId: "1", discussionId: "a" },
        { findingId: "2", discussionId: "gone" },
      ],
      fixed: 1,
    });
    await s.finding("SQL injection", "critical", 40, completed);

    await updateStatusComment(s.sql, s.context, {
      changeRequestId: s.changeRequestId,
      create: true,
      current: {
        id: completed,
        kind: "review",
        state: "completed",
        headSha: head,
      },
      notices: [],
      simulated: false,
    });

    expect(s.gitlab.notes[0]?.body).toContain(
      "Open findings: 1 · 1 fixed by the last push",
    );
  });

  it("does not call Findings of a later, unfinished Run below the blocking severity", async () => {
    const s = await setup();
    const approving = {
      kind: "review",
      headSha: head,
      verdict: "approved",
      resolve: [],
    };
    const approved = await s.run("completed", 20, approving);
    await s.finding("Naming", "low", 40, approved);
    const partial = await s.run("failed", 5, {
      ...approving,
      verdict: "requested_changes",
    });
    await s.finding("SQL injection", "critical", 41, partial);

    await updateStatusComment(s.sql, s.context, {
      changeRequestId: s.changeRequestId,
      create: true,
      current: { id: partial, kind: "review", state: "failed", headSha: head },
      notices: [],
      simulated: false,
    });

    const body = s.gitlab.notes[0]?.body ?? "";
    expect(body).toContain("✅ **Approved** · 2 open findings");
    expect(body).not.toContain("below the blocking severity");
  });

  it("totals tokens and cost per Run and per Change Request; an unpriced call makes a total a lower bound", async () => {
    const s = await setup();
    const calls = async (
      runId: number,
      rows: [string, number, number, number, number | null][],
    ) => {
      for (const [role, input, output, cached, cost] of rows)
        await s.sql`
          insert into model_call (run_id, role, model, input_tokens, output_tokens,
            cached_tokens, cache_write_tokens, cost)
          values (${runId}, ${role}, ${`scenario-${role}`}, ${input}, ${output},
            ${cached}, 0, ${cost})`;
    };
    const earlier = await s.run("completed", 30);
    await calls(earlier, [
      ["review", 600, 200, 400, 0.0049],
      ["summary", 300, 50, 0, 0.0004],
    ]);
    const current = await s.run("completed", 5);
    await calls(current, [
      ["review", 1500, 100, 0, 0.006],
      ["summary", 300, 50, 0, null],
    ]);

    await updateStatusComment(s.sql, s.context, {
      changeRequestId: s.changeRequestId,
      create: true,
      current: {
        id: current,
        kind: "review",
        state: "completed",
        headSha: head,
      },
      notices: [],
      cost: await runCost(s.sql, {
        id: current,
        changeRequestId: s.changeRequestId,
      }),
      simulated: false,
    });

    const body = s.gitlab.notes[0]?.body ?? "";
    expect(body).toContain(
      "<details><summary>Run history: 3,500 tokens · ≥ $0.011</summary>",
    );
    expect(body).toContain(
      "| walkthrough | `scenario-summary` | 300 | 50 | 0 | 0 | n/a |",
    );
    expect(body).toMatch(
      /\| 2 \| [^|]+\| review `a71d2c0f` \| ✅ completed \| 1,950 \| ≥ \$0\.0060 \|/,
    );
    expect(body).toMatch(
      /\| 1 \| [^|]+\| review `a71d2c0f` \| ✅ completed \| 1,550 \| ≈ \$0\.0053 \|/,
    );
  });

  it("counts a Change Request's Runs from 1 whatever the Run ids are", async () => {
    const s = await setup();
    const [other] = await s.sql<{ id: string }[]>`
      insert into change_request (project_id, iid, head_sha, state)
      select project_id, 8, head_sha, 'opened' from change_request
      where id = ${s.changeRequestId} returning id`;
    for (let i = 0; i < 5; i++)
      await s.sql`
        insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at, started_at)
        values (${other?.id ?? 0}, 'group/app', 'review', 'completed', now(), now(), now())`;
    const first = await s.run("running", 0);
    expect(first).toBeGreaterThan(5);

    await updateStatusComment(s.sql, s.context, {
      changeRequestId: s.changeRequestId,
      create: true,
      current: { id: first, kind: "review", state: "running", headSha: head },
      notices: [],
      simulated: false,
    });

    const body = s.gitlab.notes[0]?.body ?? "";
    expect(body).toContain("Reviewing `a71d2c0f` (Run 1, started");
    expect(body).not.toContain("Run history");
  });
  it("shows the walkthrough and Reviewer Guide of the published Review, never those of a Run that is still going or failed", async () => {
    const s = await setup();
    const published = {
      kind: "review",
      headSha: head,
      resolve: [],
      walkthrough: "- Published walkthrough.",
      guide: { effort: 2, effortReason: "Published guide." },
    };
    await s.run("completed", 30, published);
    const unpublished = {
      ...published,
      walkthrough: "- Unpublished walkthrough.",
      guide: { effort: 5, effortReason: "Unpublished guide." },
    };
    const failed = await s.run("failed", 10, unpublished);
    const running = await s.run("running", 1);
    const write = (id: number, state: string) =>
      updateStatusComment(s.sql, s.context, {
        changeRequestId: s.changeRequestId,
        create: true,
        current: { id, kind: "review", state, headSha: head },
        notices: [],
        simulated: false,
      });

    for (const [id, state] of [
      [running, "running"],
      [failed, "failed"],
    ] as const) {
      expect((await write(id, state)).ok).toBe(true);
      const body = s.gitlab.notes[0]?.body ?? "";
      expect(body).toContain("Published walkthrough.");
      expect(body).toContain("effort 2/5");
      expect(body).not.toContain("Unpublished");
    }
  });
});

describe("syncRunHistory", () => {
  const call = (
    s: Awaited<ReturnType<typeof setup>>,
    runId: number,
    cost: number,
  ) =>
    s.sql`
      insert into model_call (run_id, role, model, input_tokens, output_tokens,
        cached_tokens, cache_write_tokens, cost)
      values (${runId}, 'summary', 'scenario-summary', 1000, 100, 0, 0, ${cost})`;

  it("adds a reply Run and its cost to the Run history, and leaves the rest of the comment alone", async () => {
    const s = await setup();
    const review = await s.run("completed", 30, {
      kind: "review",
      headSha: head,
      resolve: [],
      verdict: "requested_changes",
      walkthrough: "- Adds a loop.",
    });
    await call(s, review, 0.09);
    await s.finding("Off by one", "high", 41, review);
    await updateStatusComment(s.sql, s.context, {
      changeRequestId: s.changeRequestId,
      create: true,
      current: {
        id: review,
        kind: "review",
        state: "completed",
        headSha: head,
      },
      notices: ["Review notice."],
      cost: await runCost(s.sql, {
        id: review,
        changeRequestId: s.changeRequestId,
      }),
      simulated: false,
    });
    const before = s.gitlab.notes[0]?.body ?? "";
    const reply = await s.run("completed", 5, undefined, null, "reply");
    await call(s, reply, 0.005);

    const synced = await syncRunHistory(
      s.sql,
      s.context,
      {
        id: reply,
        changeRequestId: s.changeRequestId,
        kind: "reply",
        state: "completed",
        headSha: head,
      },
      await runCost(s.sql, { id: reply, changeRequestId: s.changeRequestId }),
    );

    expect(synced.ok).toBe(true);
    const after = s.gitlab.notes[0]?.body ?? "";
    const history = "<details><summary>Run history";
    expect(after).toContain(
      "<details><summary>Run history: 2,200 tokens · ≈ $0.095</summary>",
    );
    expect(after).toMatch(
      /\| 2 \| [^|]+\| reply `a71d2c0f` \| ✅ completed \| 1,100 \| ≈ \$0\.0050 \|/,
    );
    expect(after).toMatch(
      /\| 1 \| [^|]+\| review `a71d2c0f` \| ✅ completed \| 1,100 \| ≈ \$0\.090 \|/,
    );
    expect(after.slice(0, after.indexOf(history))).toBe(
      before.slice(0, before.indexOf(history)),
    );
    expect(after.slice(after.indexOf("<sub>"))).toBe(
      before.slice(before.indexOf("<sub>")),
    );
  });

  it("adds the Run history before the footer when the comment has none yet", async () => {
    const s = await setup();
    const failed = await s.run("failed", 30);
    await updateStatusComment(s.sql, s.context, {
      changeRequestId: s.changeRequestId,
      create: true,
      current: { id: failed, kind: "review", state: "failed", headSha: head },
      notices: [],
      simulated: false,
      failure: { error: "boom", attempt: 3, maxAttempts: 3 },
    });
    const before = s.gitlab.notes[0]?.body ?? "";
    expect(before).not.toContain("Run history");
    const reply = await s.run("completed", 5, undefined, null, "reply");
    await call(s, reply, 0.005);

    const synced = await syncRunHistory(
      s.sql,
      s.context,
      {
        id: reply,
        changeRequestId: s.changeRequestId,
        kind: "reply",
        state: "completed",
        headSha: head,
      },
      await runCost(s.sql, { id: reply, changeRequestId: s.changeRequestId }),
    );

    expect(synced.ok).toBe(true);
    const after = s.gitlab.notes[0]?.body ?? "";
    const history = after.indexOf("<details><summary>Run history");
    expect(history).toBeGreaterThan(0);
    expect(after.indexOf("<sub>crunch-it")).toBeGreaterThan(history);
    expect(after).toMatch(
      /\| 2 \| [^|]+\| reply `a71d2c0f` \| ✅ completed \|/,
    );
    expect(after.slice(0, history)).toBe(
      before.slice(0, before.indexOf("<sub>")),
    );
  });

  it("creates no Status Comment when the Change Request has none", async () => {
    const s = await setup();
    const reply = await s.run("completed", 5, undefined, null, "reply");
    await call(s, reply, 0.005);

    const synced = await syncRunHistory(
      s.sql,
      s.context,
      {
        id: reply,
        changeRequestId: s.changeRequestId,
        kind: "reply",
        state: "completed",
        headSha: head,
      },
      await runCost(s.sql, { id: reply, changeRequestId: s.changeRequestId }),
    );

    expect(synced.ok).toBe(true);
    expect(s.gitlab.notes).toEqual([]);
  });
});
