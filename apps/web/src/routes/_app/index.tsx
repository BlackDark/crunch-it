import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Inbox,
  Lock,
  Wallet,
} from "lucide";
import { createSignal, Errored, For, Loading, Show } from "solid-js";
import { Page, PageHeader } from "../../components/app-shell.tsx";
import {
  CapMeters,
  isReached,
  metersOf,
  ratioOf,
} from "../../components/cap-meter.tsx";
import { ColumnChart } from "../../components/column-chart.tsx";
import { Icon } from "../../components/icon.tsx";
import { ShareBar } from "../../components/model-costs.tsx";
import { ProjectPath } from "../../components/project-path.tsx";
import { RunList } from "../../components/run-list.tsx";
import { Stat } from "../../components/stat.tsx";
import { EmptyState, ErrorState } from "../../components/states.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { learningsQuery, overviewQuery } from "../../lib/api.ts";
import {
  compact,
  count,
  duration,
  monthName,
  relative,
  shortDay,
  usd,
  usdAxis,
} from "../../lib/format.ts";
import { useLearningAction } from "../../lib/learning-actions.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/")({
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(overviewQuery());
    void context.queryClient.prefetchQuery(learningsQuery());
  },
  component: OverviewPage,
});

function OverviewSkeleton() {
  return (
    <div class="grid grid-cols-1 gap-4 lg:gap-6">
      <Skeleton class="h-[132px] rounded-card" />
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <For each={[1, 2, 3, 4]}>
          {() => <Skeleton class="h-[104px] rounded-card" />}
        </For>
      </div>
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <Skeleton class="h-80 rounded-card lg:col-span-8" />
        <Skeleton class="h-80 rounded-card lg:col-span-4" />
      </div>
    </div>
  );
}

function OverviewPage() {
  const retry = useRetry();
  const overview = useQuery(() => overviewQuery());
  return (
    <Page>
      <Errored
        fallback={(error, reset) => (
          <ErrorState error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading
          fallback={
            <>
              <PageHeader title={m.overview_title()} />
              <OverviewSkeleton />
            </>
          }
        >
          <PageHeader
            title={m.overview_title()}
            subtitle={m.overview_subtitle({
              month: monthName(overview.data.month),
              count: overview.data.projects,
            })}
          />
          <Show
            when={overview.data.projects > 0}
            fallback={
              <Card>
                <EmptyState
                  title={m.empty_projects_title()}
                  body={m.empty_projects_body()}
                />
              </Card>
            }
          >
            <OverviewBody />
          </Show>
        </Loading>
      </Errored>
    </Page>
  );
}

function OverviewBody() {
  const overview = useQuery(() => overviewQuery());
  const totals = () => {
    const rows = overview.data.monthByProject;
    return {
      cost: rows.reduce((sum, row) => sum + row.costUsd, 0),
      lower: rows.some((row) => row.costIsLowerBound),
      runs: rows.reduce((sum, row) => sum + row.runs, 0),
      findings: rows.reduce((sum, row) => sum + row.findings, 0),
      tokens: rows.reduce((sum, row) => sum + row.tokens, 0),
    };
  };
  const caps = () =>
    [...overview.data.caps]
      .filter((status) => metersOf(status).length > 0)
      .sort(
        (a, b) =>
          Math.max(0, ...metersOf(b).map(ratioOf)) -
          Math.max(0, ...metersOf(a).map(ratioOf)),
      );
  const columns = () =>
    overview.data.costByDay.map((day, i, all) => ({
      label: shortDay(day.day),
      value: day.costUsd,
      details: [m.chart_runs({ count: day.runs })],
      partial: i === all.length - 1,
    }));
  // Month-to-date spend run on at the same daily rate; quiet in the first days.
  const forecast = () => {
    const today = overview.data.costByDay.at(-1)?.day;
    if (!today) return undefined;
    const [year, month, day] = today.split("-").map(Number) as [
      number,
      number,
      number,
    ];
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return day >= 3 ? (totals().cost / day) * days : undefined;
  };
  const capsSubtitle = () => {
    const reached = caps().filter(isReached).length;
    return reached > 0
      ? m.caps_summary({ reached, total: caps().length })
      : m.caps_summary_none({ total: caps().length });
  };
  const [showAllCaps, setShowAllCaps] = createSignal(false);
  const maxProject = () =>
    Math.max(0, ...overview.data.monthByProject.map((p) => p.costUsd));

  return (
    <div class="grid grid-cols-1 gap-4 lg:gap-6">
      <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-6">
        <Show when={overview.data.attention.total > 0}>
          <NeedsAttention />
        </Show>
        <QueueCard wide={overview.data.attention.total === 0} />
      </div>
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <Stat
          label={m.stat_spend()}
          value={`${totals().lower ? "≥ " : ""}${usd(totals().cost)}`}
          note={
            totals().lower
              ? m.stat_spend_lower()
              : forecast() !== undefined
                ? m.stat_forecast({ amount: usd(forecast() ?? 0) })
                : `${compact(totals().tokens)} ${m.col_tokens().toLowerCase()}`
          }
        />
        <Stat label={m.stat_runs()} value={count(totals().runs)} />
        <Stat label={m.stat_findings()} value={count(totals().findings)} />
        <Link
          to="/learnings"
          search={{ state: "pending" }}
          class="rounded-card transition-transform hover:-translate-y-px"
        >
          <Stat
            label={m.stat_pending()}
            value={count(overview.data.pendingLearnings)}
            note={m.stat_pending_hint()}
            accent={overview.data.pendingLearnings > 0}
          />
        </Link>
      </div>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <Card class="flex flex-col lg:col-span-12">
          <CardHeader
            title={m.chart_cost_title()}
            subtitle={m.chart_cost_subtitle()}
          />
          <div class="flex flex-1 flex-col px-3 pb-4 sm:px-4">
            <div class="relative h-[180px] sm:h-[260px] lg:h-auto lg:min-h-[260px] lg:flex-1">
              <ColumnChart
                columns={columns()}
                format={usd}
                formatAxis={usdAxis}
                label={m.chart_cost_title()}
                fill
              />
            </div>
          </div>
        </Card>
      </div>

      <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-6">
        <Card class="lg:col-span-8">
          <CardHeader
            title={m.spend_title()}
            subtitle={m.spend_subtitle()}
            actions={
              <Link
                to="/usage"
                class="flex items-center gap-1 text-[13px] font-medium text-accent-ink hover:underline"
              >
                {m.nav_usage()} <Icon icon={ArrowRight} class="size-3.5" />
              </Link>
            }
          />
          <Show
            when={overview.data.monthByProject.length > 0}
            fallback={<EmptyState title={m.spend_none()} class="py-10" />}
          >
            <div class="px-5 pb-4">
              <div class="grid grid-cols-[minmax(0,1fr)_5rem] gap-x-4 border-b border-line pb-2 text-xs font-medium text-ink-3 sm:grid-cols-[minmax(0,1fr)_4rem_5rem_6rem]">
                <span>{m.col_project()}</span>
                <span class="text-right max-sm:hidden">{m.col_runs()}</span>
                <span class="text-right max-sm:hidden">{m.col_findings()}</span>
                <span class="text-right">{m.col_cost()}</span>
              </div>
              <For
                each={overview.data.monthByProject.slice(0, 8)}
                keyed={(row) => row.path}
              >
                {(row) => (
                  <div class="grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-x-4 border-b border-line py-2.5 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_4rem_5rem_6rem]">
                    <div class="min-w-0">
                      <Show
                        when={row().id}
                        fallback={
                          <ProjectPath path={row().path} class="text-[13px]" />
                        }
                      >
                        {(id) => (
                          <Link
                            to="/projects/$id"
                            params={{ id: String(id()) }}
                            class="hover:text-accent-ink"
                          >
                            <ProjectPath
                              path={row().path}
                              class="text-[13px]"
                            />
                          </Link>
                        )}
                      </Show>
                      <div class="mt-1.5 h-1 rounded-full bg-raised">
                        <div
                          class="h-full rounded-full bg-series-1"
                          style={{
                            width: `${maxProject() > 0 ? Math.max(1, (row().costUsd / maxProject()) * 100) : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                    <span class="text-right text-sm tabular text-ink-2 max-sm:hidden">
                      {count(row().runs)}
                    </span>
                    <span class="text-right text-sm tabular text-ink-2 max-sm:hidden">
                      {count(row().findings)}
                    </span>
                    <span class="text-right text-sm font-medium tabular">
                      {row().costIsLowerBound ? "≥ " : ""}
                      {usd(row().costUsd)}
                    </span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Card>
        <div class="lg:col-span-4">
          <ModelsThisMonth />
        </div>
      </div>

      <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-6">
        <Card class="flex flex-col lg:col-span-8">
          <CardHeader
            title={m.caps_title()}
            subtitle={caps().length > 0 ? capsSubtitle() : m.caps_subtitle()}
          />
          <div class="flex-1 divide-y divide-line px-5">
            <For
              each={showAllCaps() ? caps() : caps().slice(0, 3)}
              keyed={(status) => `${status.scope}:${status.name}`}
              fallback={
                <EmptyState icon={Wallet} title={m.caps_none()} class="py-8" />
              }
            >
              {(status) => <CapMeters status={status()} />}
            </For>
          </div>
          <Show when={caps().length > 3}>
            <button
              type="button"
              class="flex items-center justify-center gap-1.5 border-t border-line px-5 py-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-raised/60 hover:text-ink"
              aria-expanded={showAllCaps() ? "true" : "false"}
              onClick={() => setShowAllCaps((v) => !v)}
            >
              {showAllCaps()
                ? m.caps_fewer()
                : m.caps_more({ count: caps().length - 3 })}
              <Icon
                icon={showAllCaps() ? ChevronUp : ChevronDown}
                class="size-3.5"
              />
            </button>
          </Show>
        </Card>
        <div class="lg:col-span-4">
          <PendingLearnings />
        </div>
      </div>
    </div>
  );
}

/** The whole queue, hidden Projects included, as the metrics count it. */
function QueueCard(props: { wide: boolean }) {
  const overview = useQuery(() => overviewQuery());
  const queue = () => overview.data.queue;
  const figures = () => [
    { label: m.queue_running(), value: count(queue().running) },
    { label: m.queue_waiting(), value: count(queue().waiting) },
    {
      label: m.queue_oldest(),
      value:
        queue().oldestWaitMs === null
          ? "–"
          : duration(queue().oldestWaitMs ?? 0),
    },
  ];
  return (
    <Card class={props.wide ? "lg:col-span-12" : "lg:col-span-4"}>
      <CardHeader
        title={m.queue_title()}
        subtitle={m.queue_subtitle()}
        actions={
          <Link
            to="/runs"
            class="flex items-center gap-1 text-[13px] font-medium text-accent-ink hover:underline"
          >
            {m.nav_runs()} <Icon icon={ArrowRight} class="size-3.5" />
          </Link>
        }
      />
      <dl
        class={[
          "border-t border-line",
          props.wide
            ? "grid grid-cols-3 divide-x divide-line"
            : "divide-y divide-line",
        ]}
      >
        <For each={figures()} keyed={(figure) => figure.label}>
          {(figure) => (
            <div
              class={[
                "min-w-0 px-5 py-3",
                { "flex items-baseline justify-between gap-3": !props.wide },
              ]}
            >
              <dt class="truncate text-xs font-medium text-ink-2">
                {figure().label}
              </dt>
              <dd
                class={[
                  "truncate font-semibold tracking-tight tabular text-ink",
                  props.wide ? "mt-1 text-xl" : "text-lg",
                ]}
              >
                {figure().value}
              </dd>
            </div>
          )}
        </For>
      </dl>
    </Card>
  );
}

/** Recent Runs that failed, hit their budget or were refused by a cap. */
function NeedsAttention() {
  const overview = useQuery(() => overviewQuery());
  return (
    <Card class="lg:col-span-8">
      <CardHeader
        title={m.attention_title()}
        subtitle={m.attention_subtitle()}
        actions={
          <Link
            to="/runs"
            search={{ attention: true }}
            class="flex items-center gap-1 text-[13px] font-medium text-accent-ink hover:underline"
          >
            {m.attention_all({ count: count(overview.data.attention.total) })}
            <Icon icon={ArrowRight} class="size-3.5" />
          </Link>
        }
      />
      <RunList runs={overview.data.attention.runs} />
    </Card>
  );
}

function ModelsThisMonth() {
  const overview = useQuery(() => overviewQuery());
  return (
    <Card>
      <CardHeader
        title={m.models_month_title()}
        subtitle={m.models_month_subtitle()}
        actions={
          <Link
            to="/usage"
            search={{ by: "model", range: "month" }}
            class="flex items-center gap-1 text-[13px] font-medium text-accent-ink hover:underline"
          >
            {m.nav_usage()} <Icon icon={ArrowRight} class="size-3.5" />
          </Link>
        }
      />
      <div class="divide-y divide-line px-5 pb-2">
        <For
          each={overview.data.monthByModel.slice(0, 5)}
          keyed={(row) => row.model}
          fallback={<EmptyState title={m.spend_none()} class="py-8" />}
        >
          {(row) => (
            <div class="py-2.5">
              <div class="flex items-baseline justify-between gap-3">
                <span
                  class="truncate font-mono text-[13px]"
                  title={row().model}
                >
                  {row().model}
                </span>
                <span
                  class={[
                    "shrink-0 text-sm font-medium tabular",
                    { "text-ink-3": row().share === null },
                  ]}
                >
                  {row().share === null
                    ? m.models_no_price()
                    : `${row().costIsLowerBound ? "≥ " : ""}${usd(row().costUsd)}`}
                </span>
              </div>
              <div class="mt-1 flex items-center justify-between gap-3 text-xs text-ink-3 tabular">
                <span>
                  {compact(row().tokens)} {m.col_tokens().toLowerCase()}
                </span>
                <ShareBar share={row().share ?? undefined} />
              </div>
            </div>
          )}
        </For>
      </div>
    </Card>
  );
}

function PendingLearnings() {
  const learnings = useQuery(() => learningsQuery());
  const action = useLearningAction();
  const pending = () => learnings.data.filter((l) => l.state === "pending");
  return (
    <Card class="flex flex-col">
      <CardHeader
        title={m.pending_title()}
        actions={
          <Link
            to="/learnings"
            search={{ state: "pending" }}
            class="flex items-center gap-1 text-[13px] font-medium text-accent-ink hover:underline"
          >
            {m.pending_all()} <Icon icon={ArrowRight} class="size-3.5" />
          </Link>
        }
      />
      <Loading
        fallback={
          <div class="grid gap-3 px-5 pb-5">
            <Skeleton class="h-16" />
            <Skeleton class="h-16" />
          </div>
        }
      >
        <Show when={action.isError && action.error}>
          {(error) => (
            <p
              role="alert"
              class="mx-5 mb-2 flex items-center gap-2 text-sm text-critical-ink"
            >
              <Icon icon={CircleAlert} />
              {error().message}
            </p>
          )}
        </Show>
        <div class="flex-1 divide-y divide-line px-5 pb-2">
          <For
            each={pending().slice(0, 6)}
            keyed={(learning) => learning.id}
            fallback={
              <EmptyState icon={Inbox} title={m.pending_none()} class="py-8" />
            }
          >
            {(learning) => (
              <div class="py-3">
                <Link
                  to="/learnings"
                  search={{ state: "pending", id: learning().id }}
                  class="line-clamp-2 text-sm leading-5 text-ink hover:text-accent-ink"
                >
                  {learning().text}
                </Link>
                <div class="mt-1.5 flex items-center gap-2 text-xs text-ink-3">
                  <ProjectPath
                    path={
                      learning().project?.path ?? learning().groupPath ?? ""
                    }
                    class="min-w-0"
                  />
                  <span class="lg:max-xl:hidden">·</span>
                  <span class="shrink-0 lg:max-xl:hidden">
                    {relative(learning().createdAt) ?? m.relative_just_now()}
                  </span>
                  <Show
                    when={learning().canEdit}
                    fallback={
                      <span
                        class="ml-auto flex shrink-0 items-center gap-1 text-ink-3"
                        title={m.learning_read_only({
                          project: learning().project?.path ?? "",
                        })}
                      >
                        <Icon icon={Lock} class="size-3" />
                        {m.view_only()}
                      </span>
                    }
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      class="ml-auto shrink-0"
                      aria-label={`${m.action_accept()}: ${learning().text}`}
                      disabled={action.isPending}
                      onClick={() =>
                        action.mutate({ id: learning().id, action: "accept" })
                      }
                    >
                      <Icon icon={Check} class="size-3.5" />
                      {m.action_accept()}
                    </Button>
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
        <Show when={pending().length > 6}>
          <Link
            to="/learnings"
            search={{ state: "pending" }}
            class="border-t border-line px-5 py-2.5 text-center text-[13px] font-medium text-ink-2 transition-colors hover:bg-raised/60 hover:text-ink"
          >
            {m.pending_more({ count: pending().length - 6 })}
          </Link>
        </Show>
      </Loading>
    </Card>
  );
}
