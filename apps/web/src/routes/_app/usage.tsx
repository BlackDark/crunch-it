import type { JSX } from "@solidjs/web";
import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import { Download } from "lucide";
import {
  createMemo,
  createSignal,
  Errored,
  For,
  Loading,
  Show,
} from "solid-js";
import { z } from "zod";
import {
  AuthorNotice,
  AuthorSelect,
  useShowAuthors,
} from "../../components/author-filter.tsx";
import { CostChart } from "../../components/column-chart.tsx";
import { FindingPrecision } from "../../components/finding-precision.tsx";
import { Icon } from "../../components/icon.tsx";
import {
  ModelBreakdown,
  ModelCostTable,
} from "../../components/model-costs.tsx";
import {
  FilterBar,
  Page,
  PageHeader,
  RangeFilter,
} from "../../components/page.tsx";
import { Pager, pageSize } from "../../components/pager.tsx";
import {
  ProjectSelect,
  useProjectFilter,
} from "../../components/project-filter.tsx";
import { ProjectPath } from "../../components/project-path.tsx";
import { SortHeader } from "../../components/sort-button.tsx";
import { Stat, Stats, StatsSkeleton } from "../../components/stat.tsx";
import {
  EmptyState,
  ErrorCard,
  FilteredEmptyState,
} from "../../components/states.tsx";
import { TokenTotal } from "../../components/token-total.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Segmented } from "../../components/ui/segmented.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  findingsOf,
  type ModelRow,
  modelsQuery,
  runsOf,
  tokensOf,
  type UsageBy,
  type UsageRow,
  usageQuery,
} from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import {
  compact,
  cost,
  count,
  shortDay,
  usdHeadline,
} from "../../lib/format.ts";
import { findingsCount, runsCount, tokensCount } from "../../lib/labels.ts";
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
  const filter = (change: Record<string, unknown>) =>
    navigate({
      search: (prev) => ({ ...prev, ...change }),
      resetScroll: false,
    });
  const projects = useProjectFilter(() => search().project);
  const project = projects.project;
  const byModel = () => search().by === "model" || search().by === "purpose";
  const showAuthors = useShowAuthors();
  const author = () => (showAuthors() ? search().author : undefined);
  const query = () => ({
    ...window(search().range),
    project: projects.id(),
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
  const tableTitle = () =>
    ({
      project: m.usage_by_project(),
      group: m.usage_by_group(),
      day: m.usage_by_day(),
      model: m.usage_by_model(),
      purpose: m.usage_by_purpose(),
    })[search().by];

  const exportCsv = () => {
    const rows: object[] = byModel()
      ? models.data.map(({ model, purpose, ...row }: ModelRow) => ({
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
      <FilterBar
        range={
          <RangeFilter
            value={search().range}
            onChange={(range) => filter({ range })}
          />
        }
      >
        <ProjectSelect
          projects={projects.projects()}
          value={projects.id()}
          onChange={(project) => filter({ project })}
        />
        <AuthorSelect
          {...window(search().range)}
          value={author()}
          onChange={(value) => filter({ author: value })}
        />
        <div class="flex items-center gap-2 max-sm:basis-full! max-sm:flex-col max-sm:items-stretch max-sm:gap-1.5">
          <span
            class="shrink-0 text-xs font-medium text-ink-3"
            aria-hidden="true"
          >
            {m.by_label()}
          </span>
          <Segmented
            label={m.by_label()}
            value={search().by}
            onChange={(by) => filter({ by })}
            options={[
              { value: "project", label: m.by_project() },
              { value: "group", label: m.by_group() },
              { value: "day", label: m.by_day() },
              { value: "model", label: m.by_model() },
              { value: "purpose", label: m.by_purpose() },
            ]}
            class="max-sm:flex max-sm:[&>*]:flex-auto"
          />
        </div>
      </FilterBar>
      <AuthorNotice author={author()} />
      <Errored
        fallback={(error, reset) => (
          <ErrorCard error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading
          fallback={
            <div class="grid grid-cols-1 gap-4 lg:gap-6">
              <StatsSkeleton />
              <Skeleton class="h-[308px] rounded-card sm:h-[368px]" />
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
                  <Show
                    when={project() || author()}
                    fallback={<EmptyState title={m.usage_none()} />}
                  >
                    <FilteredEmptyState
                      title={m.usage_none()}
                      onClear={() =>
                        filter({ project: undefined, author: undefined })
                      }
                    />
                  </Show>
                </Card>
              }
            >
              <Card>
                <CardHeader
                  title={m.chart_cost_title()}
                  subtitle={`${shortDay(query().since)} – ${shortDay(query().until)}`}
                />
                <DailyColumns
                  rows={daily.data}
                  since={query().since}
                  until={query().until}
                />
              </Card>
              <Card>
                <CardHeader
                  title={tableTitle()}
                  subtitle={`${shortDay(query().since)} – ${shortDay(query().until)}`}
                  actions={
                    <Button
                      size="sm"
                      disabled={byModel() && !models.isSuccess}
                      onClick={exportCsv}
                    >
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
                              projects.projects().map((p) => [p.path, p.id]),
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
      value: cost(
        sum((r) => r.cost_usd),
        lower(),
        usdHeadline,
      ),
    },
    { label: m.usage_total_runs(), value: count(sum(runsOf)) },
    { label: m.usage_total_tokens(), value: compact(sum(tokensOf)) },
    { label: m.usage_total_findings(), value: count(sum(findingsOf)) },
  ];
  return (
    <Stats>
      <For each={items()} keyed={(item) => item.label}>
        {(item) => <Stat label={item().label} value={item().value} />}
      </For>
    </Stats>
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
              m.chart_runs({ count: runsOf(row), n: count(runsOf(row)) }),
              tokensCount(tokensOf(row)),
            ]
          : [],
      });
    }
    return out;
  });
  return <CostChart columns={columns()} />;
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

/** A group of columns, such as Tokens over its parts and their total. */
function GroupHeader(props: {
  span: number;
  hidden: string;
  children: JSX.Element;
}) {
  return (
    <th
      scope="colgroup"
      colspan={props.span}
      class={cn(
        "border-b border-line px-3 pt-2.5 pb-1.5 text-center align-bottom font-medium",
        props.hidden,
      )}
    >
      {props.children}
    </th>
  );
}

/** A part of a group, which cannot be sorted by on its own. */
function PartHeader(props: { hidden: string; children: JSX.Element }) {
  return (
    <th
      scope="col"
      class={cn(
        "px-3 py-2.5 text-right align-bottom font-medium",
        props.hidden,
      )}
    >
      {props.children}
    </th>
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
    props.by === "day" ? shortDay(row.key) : <ProjectPath path={row.key} />;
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
  // A writable derived signal: new rows or another sort start on page 1.
  const [page, setPage] = createSignal(() => {
    sorted();
    return 1;
  });
  const shown = () =>
    sorted().slice((page() - 1) * pageSize, page() * pageSize);
  const keyLabel = () =>
    ({ project: m.col_project(), group: m.col_group(), day: m.col_day() })[
      props.by
    ];
  const header = (
    key: SortKey,
    label: string,
    align: "left" | "right" = "right",
    rowSpan = 1,
  ) => (
    <SortHeader
      label={label}
      active={sort().key === key}
      desc={sort().desc}
      rowspan={rowSpan}
      class={cn(
        key === "key" && "pl-5",
        key === "cost" && "pr-5",
        "align-bottom",
        align === "right" ? "text-right" : "text-left",
      )}
      onClick={() =>
        setSort((s) => ({
          key,
          desc: s.key === key ? !s.desc : key !== "key",
        }))
      }
    />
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
        <For each={shown()} keyed={(row) => row.key}>
          {(row) => (
            <li class="px-5 py-3">
              <div class="flex items-baseline justify-between gap-3">
                <span class={cn("min-w-0 truncate", keyFont())}>
                  <KeyLink id={props.projectIds?.get(row().key)}>
                    {keyCell(row())}
                  </KeyLink>
                </span>
                <span class="shrink-0 text-sm font-semibold whitespace-nowrap tabular">
                  {cost(row().cost_usd, row().cost_is_lower_bound)}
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
                <span>{runsCount(runsOf(row()))}</span>
                <span>{tokensCount(tokensOf(row()))}</span>
                <span>{findingsCount(findingsOf(row()))}</span>
              </div>
            </li>
          )}
        </For>
      </ul>
      {/* Wider screens: every column */}
      <div class="scrollbar-thin overflow-x-auto max-md:hidden">
        <table class="w-full text-sm">
          {/* Tokens and Findings head their parts; below 1280px and 1024px
              the parts hide and each group heads only its total. */}
          <thead class="border-y border-line bg-raised/40 text-xs text-ink-3">
            <tr>
              {header("key", keyLabel(), "left", 2)}
              {header("runs", m.col_runs(), "right", 2)}
              <GroupHeader span={5} hidden="max-xl:hidden">
                {m.col_tokens()}
              </GroupHeader>
              <GroupHeader span={1} hidden="xl:hidden">
                {m.col_tokens()}
              </GroupHeader>
              <GroupHeader span={4} hidden="max-lg:hidden">
                {m.col_findings()}
              </GroupHeader>
              <GroupHeader span={1} hidden="lg:hidden">
                {m.col_findings()}
              </GroupHeader>
              <Show when={hasCommands()}>
                {header("commands", m.col_commands(), "right", 2)}
              </Show>
              {header("cost", m.col_cost(), "right", 2)}
            </tr>
            <tr>
              <PartHeader hidden="max-xl:hidden">{m.col_input()}</PartHeader>
              <PartHeader hidden="max-xl:hidden">{m.col_output()}</PartHeader>
              <PartHeader hidden="max-xl:hidden">
                {m.col_cache_read()}
              </PartHeader>
              <PartHeader hidden="max-xl:hidden">
                {m.col_cache_write()}
              </PartHeader>
              {header("tokens", m.col_total())}
              <PartHeader hidden="max-lg:hidden">{m.col_open()}</PartHeader>
              <PartHeader hidden="max-lg:hidden">{m.col_fixed()}</PartHeader>
              <PartHeader hidden="max-lg:hidden">
                {m.col_dismissed()}
              </PartHeader>
              {header("findings", m.col_total())}
            </tr>
          </thead>
          <tbody class="divide-y divide-line tabular">
            <For each={shown()} keyed={(row) => row.key}>
              {(row) => (
                <tr class="transition-colors hover:bg-raised/50">
                  {/* The key takes the room the other columns leave, so the
                      table never scrolls sideways. */}
                  <td
                    class={cn(
                      "w-full max-w-0 min-w-52 truncate py-2.5 pr-3 pl-5",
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
                    {compact(row().tokens_cache_read)}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-xl:hidden">
                    {compact(row().tokens_cache_write)}
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    <TokenTotal row={row()} />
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
                    {/* Below 1440px the share bar gives its room to the token parts. */}
                    <div class="flex items-center justify-end gap-3">
                      <div
                        class={cn(
                          "h-1.5 w-24 rounded-full bg-raised max-[90rem]:hidden",
                          props.by === "day" && "hidden",
                        )}
                        aria-hidden="true"
                      >
                        <div
                          class="h-full rounded-full bg-series-1"
                          style={{ width: `${share(row())}%` }}
                        />
                      </div>
                      <span class="min-w-20 whitespace-nowrap">
                        {cost(row().cost_usd, row().cost_is_lower_bound)}
                      </span>
                    </div>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
      <Pager
        total={sorted().length}
        pageSize={pageSize}
        page={page()}
        onPage={setPage}
      />
    </>
  );
}
