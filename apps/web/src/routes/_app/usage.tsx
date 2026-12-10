import type { JSX } from "@solidjs/web";
import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import { ArrowDown, ArrowUp, Download } from "lucide";
import {
  createMemo,
  createSignal,
  Errored,
  For,
  Loading,
  Show,
} from "solid-js";
import { z } from "zod";
import { Page, PageHeader } from "../../components/app-shell.tsx";
import {
  AuthorNotice,
  AuthorSelect,
  useShowAuthors,
} from "../../components/author-filter.tsx";
import { ColumnChart } from "../../components/column-chart.tsx";
import { FindingPrecision } from "../../components/finding-precision.tsx";
import { Icon } from "../../components/icon.tsx";
import {
  ModelBreakdown,
  ModelCostTable,
} from "../../components/model-costs.tsx";
import { EmptyState, ErrorState } from "../../components/states.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Segmented } from "../../components/ui/segmented.tsx";
import { Select } from "../../components/ui/select.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  type ModelRow,
  modelsQuery,
  projectsQuery,
  type UsageBy,
  type UsageRow,
  usageQuery,
} from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { compact, count, shortDay, usd, usdAxis } from "../../lib/format.ts";
import { dayMs, isoDay, ranges, window } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/usage")({
  validateSearch: z.object({
    range: z.enum(ranges).default("30").catch("30"),
    by: z
      .enum(["project", "group", "day", "model", "purpose"])
      .default("project")
      .catch("project"),
    project: z.number().int().optional().catch(undefined),
    author: z.string().min(1).optional().catch(undefined),
  }),
  component: UsagePage,
});

const runsOf = (row: UsageRow) =>
  row.runs_review + row.runs_full_review + row.runs_reply + row.runs_cleanup;
const tokensOf = (row: UsageRow) =>
  row.tokens_input +
  row.tokens_output +
  row.tokens_cache_read +
  row.tokens_cache_write;
const findingsOf = (row: UsageRow) =>
  row.findings_open + row.findings_fixed + row.findings_dismissed;

type SortKey = "key" | "runs" | "tokens" | "cost" | "findings" | "commands";
const sortValue: Record<SortKey, (row: UsageRow) => number | string> = {
  key: (row) => row.key,
  runs: runsOf,
  tokens: tokensOf,
  cost: (row) => row.cost_usd,
  findings: findingsOf,
  commands: (row) => row.commands,
};

function csv<Row extends object>(rows: Row[]) {
  const columns = Object.keys(rows[0] ?? { key: "" }) as (keyof Row)[];
  const cell = (value: unknown) => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [
    columns.join(","),
    ...rows.map((row) => columns.map((c) => cell(row[c])).join(",")),
  ].join("\n");
}

function UsagePage() {
  const retry = useRetry();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const projects = useQuery(() => projectsQuery());
  // A Project the user no longer sees falls back to all of them.
  const project = () => projects.data?.find((p) => p.id === search().project);
  const byModel = () => search().by === "model" || search().by === "purpose";
  const showAuthors = useShowAuthors();
  const author = () => (showAuthors() ? search().author : undefined);
  const query = () => ({
    ...window(search().range),
    project: project()?.id,
    author: author(),
    // Runs and Findings cannot be split by model: the totals stay per Project.
    by: (byModel() ? "project" : search().by) as UsageBy,
  });
  const usage = useQuery(() => usageQuery(query()));
  const models = useQuery(() => ({
    ...modelsQuery({
      ...query(),
      by: search().by === "purpose" ? "purpose" : "model",
    }),
    enabled: byModel(),
  }));
  // The chart always shows days; the table follows the grouping.
  const daily = useQuery(() => usageQuery({ ...query(), by: "day" }));
  const byLabel = () =>
    ({
      project: m.by_project(),
      group: m.by_group(),
      day: m.by_day(),
      model: m.by_model(),
      purpose: m.by_purpose(),
    })[search().by];

  const exportCsv = () => {
    const rows: object[] = byModel()
      ? (models.data ?? []).map(({ model, purpose, ...row }: ModelRow) => ({
          key: model ?? purpose,
          ...row,
        }))
      : usage.data;
    const blob = new Blob([csv(rows)], { type: "text/csv" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `crunch-it-usage-${query().since}-${query().until}-by-${search().by}${author() ? `-author-${author()}` : ""}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  return (
    <Page>
      <PageHeader title={m.usage_title()} subtitle={m.usage_subtitle()} />
      <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          label={m.range_label()}
          value={search().range}
          onChange={(range) =>
            navigate({ search: (prev) => ({ ...prev, range }) })
          }
          options={[
            { value: "7", label: m.range_7() },
            { value: "30", label: m.range_30() },
            { value: "90", label: m.range_90() },
            { value: "month", label: m.range_month() },
          ]}
        />
        <div class="flex flex-wrap items-center gap-3">
          <Select
            label={m.col_project()}
            value={String(project()?.id ?? "all")}
            onChange={(value) =>
              navigate({
                search: (prev) => ({
                  ...prev,
                  project: value === "all" ? undefined : Number(value),
                }),
              })
            }
            options={[
              { value: "all", label: m.all_projects() },
              ...(projects.data ?? []).map((p) => ({
                value: String(p.id),
                label: p.path,
                mono: true,
              })),
            ]}
            class="w-48"
          />
          <AuthorSelect
            {...window(search().range)}
            value={author()}
            onChange={(value) =>
              navigate({ search: (prev) => ({ ...prev, author: value }) })
            }
          />
          <Segmented
            label={m.by_label()}
            value={search().by}
            onChange={(by) => navigate({ search: (prev) => ({ ...prev, by }) })}
            options={[
              { value: "project", label: m.by_project() },
              { value: "group", label: m.by_group() },
              { value: "day", label: m.by_day() },
              { value: "model", label: m.by_model() },
              { value: "purpose", label: m.by_purpose() },
            ]}
          />
        </div>
      </div>
      <AuthorNotice author={author()} />
      <Errored
        fallback={(error, reset) => (
          <ErrorState error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading
          fallback={
            <div class="grid grid-cols-1 gap-4 lg:gap-6">
              <Skeleton class="h-24 rounded-card" />
              <Skeleton class="h-72 rounded-card" />
              <Skeleton class="h-96 rounded-card" />
            </div>
          }
        >
          <div
            class={[
              "grid grid-cols-1 gap-4 transition-opacity lg:gap-6",
              { "opacity-60": usage.isFetching && !usage.isLoading },
            ]}
          >
            <Totals rows={usage.data} />
            <Show
              when={usage.data.length > 0}
              fallback={
                <Card>
                  <EmptyState title={m.usage_none()} />
                </Card>
              }
            >
              <Card>
                <CardHeader
                  title={m.chart_cost_title()}
                  subtitle={`${shortDay(query().since)} – ${shortDay(query().until)}`}
                />
                <div class="px-3 pb-4 sm:px-4">
                  <DailyColumns
                    rows={daily.data}
                    since={query().since}
                    until={query().until}
                  />
                </div>
              </Card>
              <Card>
                <CardHeader
                  title={byLabel()}
                  subtitle={`${shortDay(query().since)} – ${shortDay(query().until)}`}
                  actions={
                    <Button size="sm" onClick={exportCsv}>
                      <Icon icon={Download} class="size-3.5" />
                      {m.usage_export()}
                    </Button>
                  }
                />
                <Show
                  when={byModel()}
                  fallback={
                    <UsageTable
                      rows={usage.data}
                      by={query().by}
                      projectIds={
                        query().by === "project"
                          ? new Map(
                              (projects.data ?? []).map((p) => [p.path, p.id]),
                            )
                          : undefined
                      }
                    />
                  }
                >
                  <ModelCostTable
                    since={query().since}
                    until={query().until}
                    project={query().project}
                    author={query().author}
                    by={search().by === "purpose" ? "purpose" : "model"}
                  />
                </Show>
              </Card>
              <Show when={project() && !byModel()}>
                <ModelBreakdown
                  since={query().since}
                  until={query().until}
                  project={query().project}
                  author={query().author}
                  scope={project()?.path ?? ""}
                />
              </Show>
              <FindingPrecision
                since={query().since}
                until={query().until}
                project={query().project}
                author={query().author}
                scope={project()?.path ?? m.all_projects()}
              />
            </Show>
          </div>
        </Loading>
      </Errored>
    </Page>
  );
}

function Totals(props: { rows: UsageRow[] }) {
  const sum = (pick: (row: UsageRow) => number) =>
    props.rows.reduce((total, row) => total + pick(row), 0);
  const lower = () => props.rows.some((row) => row.cost_is_lower_bound);
  const items = () => [
    {
      label: m.usage_total_cost(),
      value: `${lower() ? "≥ " : ""}${usd(sum((r) => r.cost_usd))}`,
    },
    { label: m.usage_total_runs(), value: count(sum(runsOf)) },
    { label: m.usage_total_tokens(), value: compact(sum(tokensOf)) },
    { label: m.usage_total_findings(), value: count(sum(findingsOf)) },
  ];
  return (
    <Card class="grid grid-cols-2 divide-line max-lg:[&>*:nth-child(n+3)]:border-t lg:grid-cols-4 lg:divide-x">
      <For each={items()} keyed={(item) => item.label}>
        {(item) => (
          <div class="border-line px-4 py-3 max-lg:odd:border-r sm:px-5 sm:py-4">
            <div class="text-xs font-medium text-ink-2 sm:text-[13px]">
              {item().label}
            </div>
            <div class="mt-0.5 text-xl font-semibold tracking-tight tabular sm:mt-1 sm:text-2xl">
              {item().value}
            </div>
          </div>
        )}
      </For>
    </Card>
  );
}

function DailyColumns(props: {
  rows: UsageRow[];
  since: string;
  until: string;
}) {
  const columns = createMemo(() => {
    const byDay = new Map(props.rows.map((row) => [row.key, row]));
    const out = [];
    for (
      let t = Date.parse(`${props.since}T00:00:00Z`);
      t <= Date.parse(`${props.until}T00:00:00Z`);
      t += dayMs
    ) {
      const day = isoDay(new Date(t));
      const row = byDay.get(day);
      out.push({
        label: shortDay(day),
        value: row?.cost_usd ?? 0,
        partial: day === props.until,
        details: row
          ? [
              m.chart_runs({ count: runsOf(row) }),
              `${compact(tokensOf(row))} ${m.col_tokens().toLowerCase()}`,
            ]
          : [],
      });
    }
    return out;
  });
  return (
    <div class="relative h-[180px] sm:h-[280px]">
      <ColumnChart
        columns={columns()}
        format={usd}
        formatAxis={usdAxis}
        label={m.chart_cost_title()}
        fill
      />
    </div>
  );
}

/** A Project key links to its page; other keys stay text. */
function KeyLink(props: { id: number | undefined; children: JSX.Element }) {
  return (
    <Show when={props.id} fallback={props.children}>
      {(id) => (
        <Link
          to="/projects/$id"
          params={{ id: String(id()) }}
          class="hover:text-accent-ink"
        >
          {props.children}
        </Link>
      )}
    </Show>
  );
}

function UsageTable(props: {
  rows: UsageRow[];
  by: UsageBy;
  /** Project ids by path, when the rows are Projects. */
  projectIds?: Map<string, number>;
}) {
  // Days read best in calendar order, newest first; everything else by cost.
  // A writable derived signal: a new grouping resets the user's sort.
  const [sort, setSort] = createSignal<{ key: SortKey; desc: boolean }>(() =>
    props.by === "day"
      ? { key: "key" as const, desc: true }
      : { key: "cost" as const, desc: true },
  );
  const maxCost = () => Math.max(0, ...props.rows.map((row) => row.cost_usd));
  const share = (row: UsageRow) =>
    maxCost() > 0 ? Math.max(1, (row.cost_usd / maxCost()) * 100) : 0;
  const hasCommands = () => props.rows.some((row) => row.commands > 0);
  const keyCell = (row: UsageRow) =>
    props.by === "day" ? shortDay(row.key) : row.key;
  const keyFont = () =>
    props.by === "day" ? "font-sans tabular" : "font-mono text-[13px]";
  const sorted = createMemo(() => {
    const { key, desc } = sort();
    const value = sortValue[key];
    return [...props.rows].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      const order =
        typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
      return desc ? -order : order;
    });
  });
  const keyLabel = () =>
    ({ project: m.col_project(), group: m.col_group(), day: m.col_day() })[
      props.by
    ];
  const header = (
    key: SortKey,
    label: string,
    align: "left" | "right" = "right",
  ) => (
    <th
      scope="col"
      class={[
        "px-3 py-2.5 font-medium first:pl-5 last:pr-5",
        align === "right" ? "text-right" : "text-left",
      ]}
      aria-sort={
        sort().key === key ? (sort().desc ? "descending" : "ascending") : "none"
      }
    >
      <button
        type="button"
        class={[
          "inline-flex items-center gap-1 hover:text-ink",
          { "text-ink": sort().key === key },
        ]}
        onClick={() =>
          setSort((s) => ({
            key,
            desc: s.key === key ? !s.desc : key !== "key",
          }))
        }
      >
        {label}
        <Show when={sort().key === key}>
          <Icon icon={sort().desc ? ArrowDown : ArrowUp} class="size-3" />
        </Show>
      </button>
    </th>
  );

  return (
    <>
      {/* Phones: one card per key, sorted by a control instead of headers */}
      <div class="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5 md:hidden">
        <span class="text-xs text-ink-3">{m.sort_label()}</span>
        <Segmented
          label={m.sort_label()}
          value={
            sort().key === "key"
              ? "key"
              : sort().key === "runs"
                ? "runs"
                : "cost"
          }
          onChange={(key) =>
            setSort({ key, desc: key !== "key" || props.by === "day" })
          }
          options={[
            { value: "cost", label: m.col_cost() },
            { value: "runs", label: m.col_runs() },
            {
              value: "key",
              label: props.by === "day" ? m.col_day() : m.sort_name(),
            },
          ]}
        />
      </div>
      <ul class="divide-y divide-line border-t border-line md:hidden">
        <For each={sorted()} keyed={(row) => row.key}>
          {(row) => (
            <li class="px-5 py-3">
              <div class="flex items-baseline justify-between gap-3">
                <span class={cn("truncate", keyFont())}>
                  <KeyLink id={props.projectIds?.get(row().key)}>
                    {keyCell(row())}
                  </KeyLink>
                </span>
                <span class="text-sm font-semibold tabular">
                  {row().cost_is_lower_bound ? "≥ " : ""}
                  {usd(row().cost_usd)}
                </span>
              </div>
              <Show when={props.by !== "day"}>
                <div class="mt-2 h-1 rounded-full bg-raised">
                  <div
                    class="h-full rounded-full bg-series-1"
                    style={{ width: `${share(row())}%` }}
                  />
                </div>
              </Show>
              <div class="mt-2 flex gap-4 text-xs text-ink-2 tabular">
                <span>
                  {count(runsOf(row()))} {m.col_runs().toLowerCase()}
                </span>
                <span>
                  {compact(tokensOf(row()))} {m.col_tokens().toLowerCase()}
                </span>
                <span>
                  {count(findingsOf(row()))} {m.col_findings().toLowerCase()}
                </span>
              </div>
            </li>
          )}
        </For>
      </ul>
      {/* Wider screens: every column */}
      <div class="scrollbar-thin overflow-x-auto max-md:hidden">
        <table class="w-full text-sm">
          <thead class="border-y border-line bg-raised/40 text-xs text-ink-3">
            <tr>
              {header("key", keyLabel(), "left")}
              {header("runs", m.col_runs())}
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-xl:hidden"
              >
                {m.col_input()}
              </th>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-xl:hidden"
              >
                {m.col_output()}
              </th>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-xl:hidden"
              >
                {m.col_cache()}
              </th>
              {header("tokens", m.col_tokens())}
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-lg:hidden"
              >
                {m.col_open()}
              </th>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-lg:hidden"
              >
                {m.col_fixed()}
              </th>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-lg:hidden"
              >
                {m.col_dismissed()}
              </th>
              {header("findings", m.col_findings())}
              <Show when={hasCommands()}>
                {header("commands", m.col_commands())}
              </Show>
              {header("cost", m.col_cost())}
            </tr>
          </thead>
          <tbody class="divide-y divide-line tabular">
            <For each={sorted()} keyed={(row) => row.key}>
              {(row) => (
                <tr class="transition-colors hover:bg-raised/50">
                  <td
                    class={cn(
                      "max-w-[22rem] truncate py-2.5 pr-3 pl-5",
                      keyFont(),
                    )}
                    title={row().key}
                  >
                    <KeyLink id={props.projectIds?.get(row().key)}>
                      {keyCell(row())}
                    </KeyLink>
                  </td>
                  <td class="px-3 py-2.5 text-right">{count(runsOf(row()))}</td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-xl:hidden">
                    {compact(row().tokens_input)}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-xl:hidden">
                    {compact(row().tokens_output)}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-xl:hidden">
                    {compact(
                      row().tokens_cache_read + row().tokens_cache_write,
                    )}
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    {compact(tokensOf(row()))}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-lg:hidden">
                    {count(row().findings_open)}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-lg:hidden">
                    {count(row().findings_fixed)}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-lg:hidden">
                    {count(row().findings_dismissed)}
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    {count(findingsOf(row()))}
                  </td>
                  <Show when={hasCommands()}>
                    <td class="px-3 py-2.5 text-right">
                      {count(row().commands)}
                    </td>
                  </Show>
                  <td class="py-2.5 pr-5 pl-3 text-right font-medium">
                    <div class="flex items-center justify-end gap-3">
                      <div
                        class={cn(
                          "h-1.5 w-24 rounded-full bg-raised max-lg:hidden",
                          props.by === "day" && "hidden",
                        )}
                        aria-hidden="true"
                      >
                        <div
                          class="h-full rounded-full bg-series-1"
                          style={{ width: `${share(row())}%` }}
                        />
                      </div>
                      <span class="w-20">
                        {row().cost_is_lower_bound ? "≥ " : ""}
                        {usd(row().cost_usd)}
                      </span>
                    </div>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </>
  );
}
