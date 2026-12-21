import type postgres from "postgres";

/** Deterministic noise, so every demo and screenshot shows the same data. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

const projects: [path: string, weight: number][] = [
  ["acme/platform/api-gateway", 1.4],
  ["acme/platform/auth-service", 0.9],
  ["acme/platform/billing", 1.1],
  ["acme/web/storefront", 1.2],
  ["acme/web/design-system", 0.5],
  ["acme/mobile/ios-app", 0.8],
  ["acme/data/pipeline", 0.6],
  ["tools/infra-modules", 0.3],
  ["tools/release-bot", 0.4],
];

const learnings: {
  path: string;
  group?: boolean;
  text: string;
  state: string;
  daysAgo: number;
  author: string;
  source: string;
  appliedDaysAgo?: number;
  /** A reset that disabled it, and the state it had before. */
  reset?: { id: number; before: string };
  /** The Finding a "finding" Learning was proposed from. */
  finding?: { title: string; severity: string; path: string; line: number };
}[] = [
  {
    path: "acme/platform/billing",
    text: "Amounts are integer cents end to end; flag any float arithmetic on money, including in tests.",
    state: "pending",
    daysAgo: 1,
    author: "lin",
    source: "finding",
    finding: {
      title: "Refund total sums floats",
      severity: "high",
      path: "src/refunds/total.ts",
      line: 48,
    },
  },
  {
    path: "acme/web/storefront",
    text: "Feature flags are read through useFlag(); a direct import of the flags client bypasses the kill switch.",
    state: "pending",
    daysAgo: 2,
    author: "sam",
    source: "finding",
    finding: {
      title: "Flag read bypasses the kill switch",
      severity: "medium",
      path: "src/checkout/express.tsx",
      line: 17,
    },
  },
  {
    path: "acme/platform/api-gateway",
    text: "Handlers return Problem Details (RFC 9457) for errors; do not suggest ad-hoc error shapes.",
    state: "pending",
    daysAgo: 4,
    author: "noor",
    source: "command",
  },
  {
    path: "acme/mobile/ios-app",
    text: "Accessibility labels are required on every tappable icon; a missing label is a high severity Finding.",
    state: "pending",
    daysAgo: 6,
    author: "kai",
    source: "finding",
    finding: {
      title: "Close button has no accessibility label",
      severity: "high",
      path: "Sources/Cart/CartSheet.swift",
      line: 112,
    },
  },
  {
    path: "acme/web/design-system",
    text: "Tokens come from tokens.css only. Hex colours in component styles are always a Finding.",
    state: "pending",
    daysAgo: 9,
    author: "mira",
    source: "command",
  },
  {
    path: "acme/platform/auth-service",
    text: "Session tokens are compared with timingSafeEqual; never with === or a library equals.",
    state: "active",
    daysAgo: 40,
    author: "noor",
    source: "command",
    appliedDaysAgo: 1,
  },
  {
    path: "acme/platform/api-gateway",
    text: "Rate limits live in config/limits.yaml; a hard-coded limit in a handler is a mistake.",
    state: "active",
    daysAgo: 33,
    author: "ada",
    source: "finding",
    appliedDaysAgo: 2,
  },
  {
    path: "acme/data/pipeline",
    text: "Every new DAG task sets retries and a timeout explicitly; the defaults are wrong for our workers.",
    state: "active",
    daysAgo: 70,
    author: "jo",
    source: "cli",
    appliedDaysAgo: 5,
  },
  {
    path: "acme/web/storefront",
    text: "Prices render with formatPrice(); never with toFixed().",
    state: "active",
    daysAgo: 150,
    author: "sam",
    source: "command",
    appliedDaysAgo: 120,
  },
  {
    path: "tools/infra-modules",
    text: "Module inputs carry a description and a validation block.",
    state: "active",
    daysAgo: 21,
    author: "ops",
    source: "cli",
    appliedDaysAgo: 3,
  },
  {
    path: "acme/data/pipeline",
    text: "Backfills run in batches of at most 10,000 rows and can resume.",
    state: "disabled",
    daysAgo: 40,
    author: "lena",
    source: "command",
    reset: { id: 4, before: "active" },
  },
  {
    path: "acme/data/pipeline",
    text: "Every new table gets a retention policy in the same change.",
    state: "disabled",
    daysAgo: 35,
    author: "lena",
    source: "command",
    reset: { id: 4, before: "active" },
  },
  {
    path: "acme/platform/billing",
    text: "Webhooks from the payment provider are idempotent by event id.",
    state: "disabled",
    daysAgo: 60,
    author: "lin",
    source: "command",
  },
  {
    path: "acme/mobile/ios-app",
    text: "Prefer Combine over async/await in view models.",
    state: "disabled",
    daysAgo: 90,
    author: "kai",
    source: "finding",
  },
  {
    path: "acme/web/storefront",
    text: "Images use the <Picture> component for art direction.",
    state: "expired",
    daysAgo: 45,
    author: "sam",
    source: "finding",
  },
  {
    path: "acme",
    group: true,
    text: "Commit messages and comments are in English; review findings never ask for translations of user-facing copy.",
    state: "active",
    daysAgo: 120,
    author: "ada",
    source: "cli",
    appliedDaysAgo: 1,
  },
  {
    path: "acme/platform",
    group: true,
    text: "Services log with the structured logger and never log request bodies.",
    state: "active",
    daysAgo: 80,
    author: "noor",
    source: "cli",
    appliedDaysAgo: 2,
  },
];

/** Who opens the seeded Change Requests; bots open many, as they do. */
const demoAuthors = [
  "ada",
  "grace",
  "linus",
  "renovate-bot",
  "renovate-bot",
  "dependabot",
];

const demoTitles = [
  "Fix rounding in refund totals",
  "Add retry to the payment webhook",
  "Bump eslint to 10",
  "Cache feature flags per request",
  "Move checkout to the new router",
  "Drop the legacy session table",
  "Validate SKU input on import",
  "Paginate the orders export",
  "Add dark mode to the design system",
  "Speed up the nightly pipeline",
  "Log slow queries above 500 ms",
  "Rename tenant to workspace",
];

/** Finding categories with how often people dismiss them, noisiest last. */
const demoCategories: [string, number][] = [
  ["security", 0.05],
  ["bug", 0.12],
  ["performance", 0.2],
  ["maintainability", 0.35],
  ["style", 0.6],
];

/** Findings a demo review raises, per category. */
const demoFindings: Record<
  string,
  { title: string; severity: string; path: string; line: number }[]
> = {
  security: [
    {
      title: "Session token logged at debug level",
      severity: "high",
      path: "src/auth/session.ts",
      line: 88,
    },
    {
      title: "Redirect target not checked against the allow-list",
      severity: "critical",
      path: "src/auth/callback.ts",
      line: 41,
    },
    {
      title: "SQL built by string concatenation",
      severity: "high",
      path: "src/reports/query.ts",
      line: 120,
    },
  ],
  bug: [
    {
      title: "Refund total ignores partial captures",
      severity: "high",
      path: "src/billing/refunds.ts",
      line: 57,
    },
    {
      title: "Off-by-one drops the last page of results",
      severity: "medium",
      path: "src/api/paginate.ts",
      line: 23,
    },
    {
      title: "Retry loop never resets its backoff",
      severity: "medium",
      path: "src/jobs/retry.ts",
      line: 74,
    },
  ],
  performance: [
    {
      title: "Query inside a loop over every invoice line",
      severity: "medium",
      path: "src/billing/invoice.ts",
      line: 132,
    },
    {
      title: "Whole file read into memory to count lines",
      severity: "low",
      path: "src/import/csv.ts",
      line: 19,
    },
  ],
  maintainability: [
    {
      title: "Duplicated currency rounding; use the shared helper",
      severity: "low",
      path: "src/billing/money.ts",
      line: 46,
    },
    {
      title: "Handler mixes parsing, validation and storage",
      severity: "low",
      path: "src/api/orders.ts",
      line: 210,
    },
  ],
  style: [
    {
      title: "Inconsistent naming of the cache key helpers",
      severity: "nit",
      path: "src/cache/keys.ts",
      line: 12,
    },
    {
      title: "Comment restates the code below it",
      severity: "nit",
      path: "src/jobs/schedule.ts",
      line: 65,
    },
  ],
};

/** The longest a demo Run takes, from its start to its end. */
const maxRunMs = 240_000;

/**
 * When a demo Run of the UTC day starting at `dayStart` started, from a roll
 * in [0, 1). Today's Runs end before `now`: just after midnight, when the day
 * has no room, they start the day before.
 */
export function runStart(
  dayStart: number,
  now: Date,
  day: number,
  roll: number,
) {
  if (day > 0) return new Date(dayStart + Math.floor(roll * 0.95 * 86_400_000));
  const latest = now.getTime() - maxRunMs - 60_000;
  const span = Math.max(0, latest - dayStart);
  return new Date(Math.min(dayStart + Math.floor(roll * span), latest));
}

/** Projects, 45 days of Runs with model calls and Findings, and Learnings. */
export async function seedDemo(sql: postgres.Sql, baseUrl: string, now: Date) {
  const next = random(42);
  const [forge] = await sql<{ id: string }[]>`
    insert into forge_instance (kind, base_url) values ('gitlab', ${baseUrl}) returning id`;
  const forgeId = Number(forge?.id);
  const [credential] = await sql<{ id: string }[]>`
    insert into forge_credential (forge_instance_id, name, secret_ref, bot_user_id, bot_username)
    values (${forgeId}, 'bot', 'BOT_TOKEN', 1, 'crunch_it_bot') returning id`;
  const ids = new Map<string, number>();
  const external = new Map<string, number>();
  for (const [i, [path]] of projects.entries()) {
    const [row] = await sql<{ id: string }[]>`
      insert into project (forge_instance_id, credential_id, external_id, path, default_branch, register_webhook)
      values (${forgeId}, ${credential?.id ?? 0}, ${100 + i}, ${path}, 'main', false) returning id`;
    ids.set(path, Number(row?.id));
    external.set(path, 100 + i);
  }

  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  let iid = 0;
  for (let day = 44; day >= 0; day--) {
    const start = today - day * 86_400_000;
    const weekday = new Date(start).getUTCDay();
    const busy = weekday === 0 || weekday === 6 ? 0.25 : 1;
    for (const [path, weight] of projects) {
      // Today the platform runs hot, so the demo shows caps near and over.
      const boost =
        day === 0
          ? path.startsWith("acme/platform")
            ? 3
            : path === "acme/web/storefront"
              ? 2.2
              : 1
          : 1;
      const runs = Math.round(
        next() * 4 * weight * busy * boost + (day === 0 ? weight : 0),
      );
      for (let r = 0; r < runs; r++) {
        const at = runStart(start, now, day, next());
        iid++;
        // One in twelve was only seen through comments: no title, no state.
        const shell = next() < 0.08;
        const title =
          demoTitles[Math.floor(next() * demoTitles.length)] ?? "Update";
        const state = day < 3 ? "opened" : next() < 0.75 ? "merged" : "closed";
        const [cr] = await sql<{ id: string }[]>`
          insert into change_request (project_id, iid, title, state, author_username)
          values (${ids.get(path) ?? 0}, ${iid}, ${shell ? null : title},
            ${shell ? null : state},
            ${shell ? null : (demoAuthors[Math.floor(next() * demoAuthors.length)] ?? null)})
          returning id`;
        const roll = next();
        const kind =
          roll < 0.7
            ? "review"
            : roll < 0.8
              ? "full_review"
              : roll < 0.95
                ? "reply"
                : "cleanup";
        const failed = kind !== "cleanup" && next() < 0.04;
        const finished = new Date(
          at.getTime() + 40_000 + next() * (maxRunMs - 40_000),
        );
        const [run] = await sql<{ id: string }[]>`
          insert into run (change_request_id, project_path, kind, state, stop_reason, error,
            attempt, not_before, max_wait_at, created_at, started_at, finished_at)
          values (${cr?.id ?? 0}, ${path}, ${kind}, ${failed ? "failed" : "completed"},
            ${failed ? "error" : null},
            ${failed ? "review model claude-sonnet-5-5 at api.anthropic.com answered 529: overloaded" : null},
            ${failed ? 3 : 1}, ${at}, ${at}, ${at}, ${at}, ${finished})
          returning id`;
        if (kind === "cleanup") continue;
        // Review calls on the review model, then one summary call (the
        // walkthrough, or the reply). One Run in 25 ran on the fallback model,
        // which has no price.
        const onFallback = next() < 0.04;
        const roles = [
          ...Array.from(
            { length: kind === "reply" ? 0 : 1 + Math.floor(next() * 3) },
            () => "review",
          ),
          "summary",
        ];
        for (const role of roles) {
          const summary = role === "summary";
          const input = Math.floor(
            (summary ? 4_000 : 20_000) + next() * (summary ? 16_000 : 140_000),
          );
          const output = Math.floor(1_000 + next() * 9_000);
          const model = onFallback
            ? "qwen3-coder-local"
            : summary
              ? "claude-haiku-5-5"
              : "claude-sonnet-5-5";
          const rate = summary ? 0.3 : 1;
          const cost = onFallback
            ? null
            : ((input * 2.5 + output * 12) / 1_000_000) *
              rate *
              (kind === "full_review" ? 2.2 : 1) *
              boost;
          await sql`
            insert into model_call (run_id, role, fallback, model, input_tokens, output_tokens, cached_tokens, cache_write_tokens, cost, created_at)
            values (${run?.id ?? 0}, ${role}, ${onFallback}, ${model}, ${input}, ${output}, ${Math.floor(input * 0.4)}, 0, ${cost}, ${at})`;
        }
        if (kind === "review" || kind === "full_review") {
          const findings = Math.floor(next() * 4);
          for (let f = 0; f < findings; f++) {
            const [category, noise] =
              demoCategories[Math.floor(next() * demoCategories.length)] ??
              (["bug", 0.1] as const);
            const state =
              next() < noise ? "dismissed" : next() < 0.6 ? "fixed" : "open";
            // Picked by Run and position, so the random sequence stays as it was.
            const samples = demoFindings[category] ?? [];
            const sample = samples[(Number(run?.id) + f) % samples.length];
            await sql`
              insert into finding (change_request_id, first_run_id, severity, title, category, message, path, start_line, end_line, side, state)
              values (${cr?.id ?? 0}, ${run?.id ?? 0}, ${sample?.severity ?? "medium"}, ${sample?.title ?? null}, ${category}, 'demo',
                ${sample?.path ?? "src/a.ts"}, ${sample?.line ?? 1}, ${sample?.line ?? 1}, 'new', ${state})`;
          }
        }
      }
    }
  }

  for (const learning of learnings) {
    const created = new Date(now.getTime() - learning.daysAgo * 86_400_000);
    const active = learning.state === "active" || learning.state === "disabled";
    let findingId: number | null = null;
    if (learning.finding) {
      iid++;
      const { title, severity, path, line } = learning.finding;
      const [row] = await sql<{ id: string }[]>`
        with cr as (
          insert into change_request (project_id, iid) values (${ids.get(learning.path) ?? 0}, ${iid}) returning id
        ), run as (
          insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at, created_at)
          select id, ${learning.path}, 'review', 'completed', ${created}, ${created}, ${created} from cr
          returning id, change_request_id
        )
        insert into finding (change_request_id, first_run_id, severity, title, category, message, path, start_line, end_line, side)
        select change_request_id, id, ${severity}, ${title}, 'bug', ${title}, ${path}, ${line}, ${line}, 'new' from run
        returning id`;
      findingId = Number(row?.id);
    }
    await sql`
      insert into learning (forge_instance_id, scope, project_id, group_path, text, state, source, author,
        confirmed_by, confirmed_at, last_applied_at, created_at, updated_at, source_finding_id,
        reset_id, state_before_reset)
      values (${forgeId}, ${learning.group ? "group" : "project"},
        ${learning.group ? null : (ids.get(learning.path) ?? null)}, ${learning.group ? learning.path : null},
        ${learning.text}, ${learning.state}, ${learning.source}, ${learning.author},
        ${active ? "ada" : null},
        ${active ? new Date(Math.min(created.getTime() + 86_400_000, now.getTime())) : null},
        ${learning.appliedDaysAgo === undefined ? null : new Date(now.getTime() - learning.appliedDaysAgo * 86_400_000)},
        ${created}, ${created}, ${findingId},
        ${learning.reset?.id ?? null}, ${learning.reset?.before ?? null})`;
  }
  // Resets made in the demo get ids after the seeded ones.
  await sql`select setval('learning_reset_id', 100)`;
  await seedQueue(sql, ids, iid);
  return external;
}

/**
 * Runs on workers and in the queue, one per waiting reason, with Runs of the
 * hidden Project in between, and Runs that need attention. Times are relative
 * to the database's clock, as the queue reads them.
 */
async function seedQueue(
  sql: postgres.Sql,
  ids: Map<string, number>,
  lastIid: number,
) {
  let iid = lastIid;
  const seconds = (value: number) =>
    sql`now() + ${value}::int * interval '1 second'`;
  const changeRequest = async (
    path: string,
    title: string,
    lease?: { owner: string; in: number },
  ) => {
    iid++;
    const [row] = await sql<{ id: string }[]>`
      insert into change_request (project_id, iid, title, state, lease_owner,
        lease_expires_at, lease_heartbeat_at)
      values (${ids.get(path) ?? 0}, ${iid}, ${title}, 'opened', ${lease?.owner ?? null},
        ${lease ? seconds(lease.in) : null}, ${lease ? seconds(lease.in - 60) : null})
      returning id`;
    return Number(row?.id);
  };
  const run = async (
    changeRequestId: number,
    path: string,
    fields: {
      state: string;
      due: number;
      kind?: string;
      startedAgo?: number;
      error?: string;
      stopReason?: string;
      cost?: number;
    },
  ) => {
    const finished = ![
      "queued",
      "retry_wait",
      "running",
      "publishing",
    ].includes(fields.state);
    const [row] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, error, stop_reason,
        attempt, not_before, max_wait_at, created_at, started_at, finished_at)
      values (${changeRequestId}, ${path}, ${fields.kind ?? "review"}, ${fields.state},
        ${fields.error ?? null}, ${fields.stopReason ?? null},
        ${fields.state === "retry_wait" ? 2 : 1}, ${seconds(fields.due)},
        ${seconds(fields.due + 600)},
        ${seconds(Math.min(fields.due, -(fields.startedAgo ?? 0), 0) - 30)},
        ${fields.startedAgo === undefined ? null : seconds(-fields.startedAgo)},
        ${finished ? seconds(fields.due + 90) : null})
      returning id`;
    if (fields.cost !== undefined)
      await sql`
        insert into model_call (run_id, role, model, input_tokens, output_tokens,
          cached_tokens, cache_write_tokens, cost)
        values (${row?.id ?? 0}, 'review', 'claude-sonnet-5-5', 80000, 4000, 30000, 0,
          ${fields.cost})`;
  };
  const worker = (n: number) =>
    `crunch-worker-${n}.internal:${40 + n}:6f1c2a${n}e-demo`;
  const hidden = "tools/release-bot";

  const billing = await changeRequest(
    "acme/platform/billing",
    "Fix rounding in refund totals",
    { owner: worker(1), in: 45 },
  );
  await run(billing, "acme/platform/billing", {
    state: "running",
    due: -200,
    startedAgo: 190,
    cost: 0.42,
  });
  await run(billing, "acme/platform/billing", {
    state: "queued",
    kind: "reply",
    due: -20,
  });
  const storefront = await changeRequest(
    "acme/web/storefront",
    "Move checkout to the new router",
    { owner: worker(2), in: 50 },
  );
  await run(storefront, "acme/web/storefront", {
    state: "publishing",
    due: -400,
    startedAgo: 380,
    cost: 1.18,
  });
  await run(
    await changeRequest(hidden, "Release 4.2", { owner: worker(3), in: 30 }),
    hidden,
    { state: "running", due: -90, startedAgo: 80 },
  );
  await run(
    await changeRequest(
      "acme/platform/api-gateway",
      "Paginate the orders export",
      {
        owner: worker(4),
        in: -25,
      },
    ),
    "acme/platform/api-gateway",
    { state: "running", due: -700, startedAgo: 600, cost: 0.2 },
  );
  await run(await changeRequest(hidden, "Bump the changelog tool"), hidden, {
    state: "queued",
    due: -140,
  });
  await run(await changeRequest(hidden, "Sign release tags"), hidden, {
    state: "queued",
    due: -130,
  });
  await run(
    await changeRequest(
      "acme/platform/auth-service",
      "Rename tenant to workspace",
    ),
    "acme/platform/auth-service",
    { state: "queued", due: -110 },
  );
  await run(
    await changeRequest(
      "acme/mobile/ios-app",
      "Cache feature flags per request",
    ),
    "acme/mobile/ios-app",
    {
      state: "retry_wait",
      due: -60,
      error:
        "review model claude-sonnet-5-5 at api.anthropic.com answered 529: overloaded",
    },
  );
  await run(await changeRequest(hidden, "Drop Node 20"), hidden, {
    state: "queued",
    due: -45,
  });
  await run(
    await changeRequest("acme/data/pipeline", "Speed up the nightly pipeline"),
    "acme/data/pipeline",
    {
      state: "retry_wait",
      due: 50,
      error: "git fetch from gitlab.internal timed out after 120 s",
    },
  );
  await run(
    await changeRequest(
      "acme/web/design-system",
      "Add dark mode to the design system",
    ),
    "acme/web/design-system",
    { state: "queued", due: 35 },
  );
  await run(
    await changeRequest(
      "acme/platform/api-gateway",
      "Log slow queries above 500 ms",
    ),
    "acme/platform/api-gateway",
    { state: "publishing", due: 25, startedAgo: 300, cost: 0.31 },
  );

  for (const [path, title, state, stopReason, hoursAgo] of [
    [
      "acme/platform/api-gateway",
      "Validate SKU input on import",
      "skipped",
      "daily_cap",
      2,
    ],
    [
      "acme/web/storefront",
      "Drop the legacy session table",
      "budget_exceeded",
      "budget_exceeded",
      20,
    ],
    [
      "acme/platform/billing",
      "Add retry to the payment webhook",
      "skipped",
      "hourly_cap",
      30,
    ],
  ] as const)
    await run(await changeRequest(path, title), path, {
      state,
      stopReason,
      due: -hoursAgo * 3600,
      startedAgo: state === "budget_exceeded" ? hoursAgo * 3600 : undefined,
      cost: state === "budget_exceeded" ? 5.02 : undefined,
    });

  // renovate-bot is an ignored author in acme's settings: each of its pushes
  // leaves a silent skip, which the lists hide unless asked.
  for (const [i, path] of [
    "acme/platform/api-gateway",
    "acme/web/storefront",
    "acme/platform/billing",
    "acme/data/pipeline",
  ].entries()) {
    const cr = await changeRequest(
      path,
      `chore(deps): update dependency ${["zod", "vite", "hono", "postgres"][i]}`,
    );
    for (const hoursAgo of [3 + i * 5, 26 + i * 7])
      await run(cr, path, {
        state: "skipped",
        stopReason: "ignored_author",
        due: -hoursAgo * 3600,
      });
  }
}
