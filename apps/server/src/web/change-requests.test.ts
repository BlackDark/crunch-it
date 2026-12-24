import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { usageReport } from "../usage/usage.ts";
import type { VisibleProject } from "./access.ts";
import {
  type ChangeRequestQuery,
  changeRequestDetail,
  changeRequestList,
  runDetail,
} from "./change-requests.ts";

async function estate() {
  const sql = postgres(await createMigratedTestDatabase(), {
    max: 2,
    onnotice: () => {},
  });
  onTestFinished(() => sql.end());
  const [forge] = await sql<{ id: string }[]>`
    insert into forge_instance (kind, base_url) values ('gitlab', 'https://gitlab.test/')
    returning id`;
  const [credential] = await sql<{ id: string }[]>`
    insert into forge_credential (forge_instance_id, name, secret_ref)
    values (${forge?.id ?? 0}, 'bot', 'BOT_TOKEN') returning id`;
  const projects: VisibleProject[] = [];
  for (const [externalId, path, accessLevel] of [
    [1, "acme/app", 40],
    [2, "acme/web", 20],
  ] as const) {
    const [row] = await sql<{ id: string }[]>`
      insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
      values (${forge?.id ?? 0}, ${credential?.id ?? 0}, ${externalId}, ${path}, false)
      returning id`;
    projects.push({ id: Number(row?.id), externalId, path, accessLevel });
  }
  let iid = 0;
  const changeRequest = async (
    project: VisibleProject,
    fields: { title?: string | null; state?: string | null } = {},
  ) => {
    iid += 1;
    const [row] = await sql<{ id: string }[]>`
      insert into change_request (project_id, iid, title, state)
      values (${project.id}, ${iid}, ${fields.title === undefined ? `CR ${iid}` : fields.title},
        ${fields.state === undefined ? "opened" : fields.state})
      returning id`;
    return Number(row?.id);
  };
  const run = async (
    changeRequestId: number,
    at: string,
    costs: (number | null)[],
    fields: {
      state?: string;
      kind?: string;
      error?: string;
      stopReason?: string;
    } = {},
  ) => {
    const [row] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, error,
        stop_reason, not_before, max_wait_at, created_at, started_at, finished_at)
      values (${changeRequestId}, 'p', ${fields.kind ?? "review"},
        ${fields.state ?? "completed"}, ${fields.error ?? null},
        ${fields.stopReason ?? null}, ${at}, ${at},
        ${at}, ${at}, ${new Date(Date.parse(at) + 90_000)})
      returning id`;
    for (const [i, cost] of costs.entries())
      await sql`
        insert into model_call (run_id, role, model, input_tokens, output_tokens,
          cached_tokens, cache_write_tokens, cost, created_at)
        values (${row?.id ?? 0}, ${i === 0 ? "review" : "summary"}, ${i === 0 ? "big" : "small"},
          10, 1, 0, 0, ${cost}, ${at})`;
    return Number(row?.id);
  };
  const finding = async (
    runId: number,
    changeRequestId: number,
    state: string,
  ) =>
    sql`
      insert into finding (change_request_id, first_run_id, severity, category,
        title, message, path, start_line, end_line, side, state)
      values (${changeRequestId}, ${runId}, 'high', 'bug', 'Off by one', 'm', 'a.ts', 3, 3, 'new', ${state})`;
  return { sql, projects, changeRequest, run, finding };
}

const december: ChangeRequestQuery = {
  since: new Date("2026-12-01T00:00:00Z"),
  until: new Date("2027-01-01T00:00:00Z"),
  sort: "cost",
  desc: true,
  page: 1,
  authorProjects: [],
};

describe("changeRequestList", () => {
  it("counts cost in range and in total for Runs in two months, and Findings first raised in range", async () => {
    const e = await estate();
    const [app] = e.projects as [VisibleProject];
    const cr = await e.changeRequest(app, { title: "Refund totals" });
    const november = await e.run(cr, "2026-11-20T10:00:00Z", [5]);
    const first = await e.run(cr, "2026-12-02T10:00:00Z", [1, 0.5]);
    await e.run(cr, "2026-12-03T10:00:00Z", [null]);
    await e.finding(november, cr, "open");
    await e.finding(first, cr, "fixed");
    await e.finding(first, cr, "pending");

    const list = await changeRequestList(e.sql, e.projects, december);

    expect(list.total).toBe(1);
    expect(list.rows).toEqual([
      expect.objectContaining({
        id: cr,
        title: "Refund totals",
        projectPath: "acme/app",
        runs: 2,
        findings: 1,
        cost: 1.5,
        costIsLowerBound: true,
        totalCost: 6.5,
        lastRunAt: new Date("2026-12-03T10:00:00Z"),
      }),
    ]);
  });

  it("knows the total cost of a Change Request with a Run that made no model calls", async () => {
    const e = await estate();
    const [app] = e.projects as [VisibleProject];
    const cr = await e.changeRequest(app);
    await e.run(cr, "2026-12-02T10:00:00Z", [1]);
    await e.run(cr, "2026-12-03T10:00:00Z", [], { state: "queued" });

    const list = await changeRequestList(e.sql, e.projects, december);

    expect(list.rows).toEqual([
      expect.objectContaining({ totalCost: 1, totalIsLowerBound: false }),
    ]);
  });

  it("sorts and pages with equal costs in a stable order", async () => {
    const e = await estate();
    const [app] = e.projects as [VisibleProject];
    const ids = [];
    for (let i = 0; i < 28; i++) {
      const cr = await e.changeRequest(app);
      await e.run(cr, "2026-12-05T10:00:00Z", [i === 27 ? 3 : 1]);
      ids.push(cr);
    }

    const one = await changeRequestList(e.sql, e.projects, december);
    const two = await changeRequestList(e.sql, e.projects, {
      ...december,
      page: 2,
    });

    expect(one.total).toBe(28);
    expect(one.rows).toHaveLength(25);
    expect(one.rows[0]?.id).toBe(ids[27]);
    const seen = [...one.rows, ...two.rows].map((row) => row.id);
    expect(new Set(seen).size).toBe(28);
    expect(seen.slice(1)).toEqual(ids.slice(0, 27).reverse());
    const ascending = await changeRequestList(e.sql, e.projects, {
      ...december,
      desc: false,
    });
    expect(ascending.rows.slice(0, 2).map((row) => row.id)).toEqual(
      ids.slice(0, 2),
    );
  });

  it("adds up to the Projects' spend on Usage for the same range", async () => {
    const e = await estate();
    const [app, web] = e.projects as [VisibleProject, VisibleProject];
    for (const [project, at, cost] of [
      [app, "2026-12-01T00:00:00Z", 2],
      [app, "2026-12-31T23:59:59Z", 0.25],
      [web, "2026-12-15T12:00:00Z", 1.125],
      [web, "2027-01-01T00:00:00Z", 9],
      [app, "2026-11-30T23:59:59Z", 9],
    ] as const) {
      await e.run(await e.changeRequest(project), at, [cost]);
    }

    const list = await changeRequestList(e.sql, e.projects, december);
    const usage = await usageReport(e.sql, {
      since: december.since,
      until: december.until,
      projectIds: e.projects.map((p) => p.id),
    });

    const sum = list.rows.reduce((total, row) => total + row.cost, 0);
    expect(usage.ok && usage.value[0]?.cost_usd).toBe(sum);
    expect(sum).toBe(3.375);
  });

  it("filters by Project, state (null as unknown) and title, and leaves out hidden Projects", async () => {
    const e = await estate();
    const [app, web] = e.projects as [VisibleProject, VisibleProject];
    const at = "2026-12-05T10:00:00Z";
    const refund = await e.changeRequest(app, { title: "Refund 100% totals" });
    const shell = await e.changeRequest(app, { title: null, state: null });
    const merged = await e.changeRequest(web, { state: "merged" });
    for (const cr of [refund, shell, merged]) await e.run(cr, at, [1]);

    const ids = async (
      query: Partial<ChangeRequestQuery>,
      projects = e.projects,
    ) =>
      (
        await changeRequestList(e.sql, projects, { ...december, ...query })
      ).rows.map((row) => row.id);

    expect(await ids({ project: app.id })).toEqual([shell, refund]);
    expect(await ids({ state: "unknown" })).toEqual([shell]);
    expect(await ids({ state: "merged" })).toEqual([merged]);
    expect(await ids({ search: "100%" })).toEqual([refund]);
    expect(await ids({ search: "_" })).toEqual([]);
    expect(await ids({}, [web])).toEqual([merged]);
  });

  it("leaves out silent skips and the Change Requests that have only those, unless asked", async () => {
    const e = await estate();
    const [app] = e.projects as [VisibleProject];
    const ignore = { state: "skipped", stopReason: "ignored_author" };
    const bot = await e.changeRequest(app);
    await e.run(bot, "2026-12-05T10:00:00Z", [], ignore);
    const reviewed = await e.changeRequest(app);
    await e.run(reviewed, "2026-12-05T10:00:00Z", [1]);
    await e.run(reviewed, "2026-12-06T10:00:00Z", [], ignore);

    const shown = await changeRequestList(e.sql, e.projects, december);
    const all = await changeRequestList(e.sql, e.projects, {
      ...december,
      silent: true,
    });

    expect(shown.rows).toEqual([
      expect.objectContaining({
        id: reviewed,
        runs: 1,
        lastRunAt: new Date("2026-12-05T10:00:00Z"),
      }),
    ]);
    expect(all.rows.map((row) => [row.id, row.runs])).toEqual([
      [reviewed, 2],
      [bot, 1],
    ]);
  });
});

describe("Change Request and Run details", () => {
  it("gives a Change Request's cost per model and Purpose, its Runs and Findings, and a Forge link", async () => {
    const e = await estate();
    const [app] = e.projects as [VisibleProject];
    const cr = await e.changeRequest(app, { title: null });
    const review = await e.run(cr, "2026-12-02T10:00:00Z", [1, 0.25]);
    await e.run(cr, "2026-12-03T10:00:00Z", [0.5], { kind: "reply" });
    await e.finding(review, cr, "open");
    await e.finding(review, cr, "dismissed");
    await e.finding(review, cr, "retired");

    const detail = await changeRequestDetail(e.sql, e.projects, cr);

    expect(detail).toMatchObject({
      title: null,
      forgeUrl: `https://gitlab.test/acme/app/-/merge_requests/${detail?.iid}`,
      totalCost: 1.75,
      findings: { open: 1, fixed: 0, dismissed: 1 },
    });
    expect(
      detail?.runs.map((run) => [run.kind, run.cost, run.findings]),
    ).toEqual([
      ["reply", 0.5, 0],
      ["review", 1.25, 2],
    ]);
    // The reply Run's call is on the review role here, so it counts as review.
    expect(detail?.pairs.map((row) => [row.model, row.purpose])).toEqual([
      ["big", "review"],
      ["small", "walkthrough"],
    ]);
    expect(await changeRequestDetail(e.sql, e.projects.slice(1), cr)).toBe(
      undefined,
    );
  });

  it("names a Change Request's author only in a Project whose authors the viewer may see", async () => {
    const e = await estate();
    const [app] = e.projects as [VisibleProject];
    const cr = await e.changeRequest(app);
    await e.sql`update change_request set author_username = 'ada' where id = ${cr}`;

    expect(
      await changeRequestDetail(e.sql, e.projects, cr, [app.id]),
    ).toMatchObject({ author: "ada" });
    expect(await changeRequestDetail(e.sql, e.projects, cr)).not.toHaveProperty(
      "author",
    );
  });

  it("shows the raw error to Maintainers only, and labels one from an earlier attempt", async () => {
    const e = await estate();
    const [app, web] = e.projects as [VisibleProject, VisibleProject];
    const failed = await e.run(
      await e.changeRequest(app),
      "2026-12-02T10:00:00Z",
      [],
      {
        state: "failed",
        error: "review model answered 400",
      },
    );
    const recovered = await e.run(
      await e.changeRequest(app),
      "2026-12-02T10:00:00Z",
      [],
      {
        state: "completed",
        error: "timeout",
      },
    );
    const capped = await e.run(
      await e.changeRequest(app),
      "2026-12-02T10:00:00Z",
      [],
      {
        state: "budget_exceeded",
        error: "turn cap of 8 per discussion reached",
      },
    );
    const hidden = await e.run(
      await e.changeRequest(web),
      "2026-12-02T10:00:00Z",
      [],
      {
        state: "failed",
        error: "secret",
      },
    );

    expect(await runDetail(e.sql, e.projects, failed)).toMatchObject({
      error: "review model answered 400",
      errorFromEarlierAttempt: false,
      durationMs: 90_000,
      triggers: [],
    });
    expect(await runDetail(e.sql, e.projects, recovered)).toMatchObject({
      error: "timeout",
      errorFromEarlierAttempt: true,
    });
    expect(await runDetail(e.sql, e.projects, capped)).toMatchObject({
      error: "turn cap of 8 per discussion reached",
      errorFromEarlierAttempt: false,
    });
    expect((await runDetail(e.sql, e.projects, hidden))?.error).toBe(null);
    expect(await runDetail(e.sql, [app], hidden)).toBe(undefined);
  });
});
