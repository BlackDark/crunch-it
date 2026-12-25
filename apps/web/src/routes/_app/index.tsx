import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import { Check, Inbox, Lock, Wallet } from "lucide";
import { createMemo, Errored, For, Loading, Show } from "solid-js";
import {
  CapMeters,
  fullestRatio,
  isReached,
  metersOf,
} from "../../components/cap-meter.tsx";
import { CostChart } from "../../components/column-chart.tsx";
import { Icon } from "../../components/icon.tsx";
import { ShareBar } from "../../components/model-costs.tsx";
import { ArrowLink, Page, PageHeader } from "../../components/page.tsx";
import { ProjectLink, ProjectPath } from "../../components/project-path.tsx";
import { QueueFigures } from "../../components/queue-figures.tsx";
import { RunList } from "../../components/run-list.tsx";
import { Stat, Stats, StatsSkeleton } from "../../components/stat.tsx";
import {
  CardSection,
  EmptyState,
  ErrorCard,
  InlineError,
} from "../../components/states.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { announce } from "../../lib/announce.ts";
import { learningsQuery, overviewQuery } from "../../lib/api.ts";
import { useRecoverFocus } from "../../lib/focus.ts";
import {
  cost,
  count,
  monthName,
  relative,
  shortDay,
  usdHeadline,
} from "../../lib/format.ts";
import { tokensCount } from "../../lib/labels.ts";
import {
  useIsChanging,
  useLearningAction,
} from "../../lib/learning-actions.ts";
import { ownerOf } from "../../lib/learning-scope.ts";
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
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <Skeleton class="h-64 rounded-card lg:col-span-8 lg:h-[332px]" />
        <Skeleton class="h-64 rounded-card lg:col-span-4 lg:h-[332px]" />
      </div>
      <StatsSkeleton notes />
      <Skeleton class="h-[308px] rounded-card sm:h-[368px]" />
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
          <>
            <PageHeader title={m.overview_title()} />
            <ErrorCard error={error()} retry={() => retry(reset)} />
          </>
        )}
      >
        <Loading
          fallback={
            <>
              {/* The subtitle's line stays empty, so nothing moves once it fills. */}
              <PageHeader title={m.overview_title()} subtitle={"\u00a0"} />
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
  const totals = createMemo(() => {
    const rows = overview.data.monthByProject;
    return {
      cost: rows.reduce((sum, row) => sum + row.costUsd, 0),
      lower: rows.some((row) => row.costIsLowerBound),
      runs: rows.reduce((sum, row) => sum + row.runs, 0),
      findings: rows.reduce((sum, row) => sum + row.findings, 0),
      tokens: rows.reduce((sum, row) => sum + row.tokens, 0),
    };
  });
  const caps = createMemo(() =>
    [...overview.data.caps]
      .filter((status) => metersOf(status).length > 0)
      .sort((a, b) => fullestRatio(b) - fullestRatio(a)),
  );
  const columns = () =>
    overview.data.costByDay.map((day, i, all) => ({
      label: shortDay(day.day),
      value: day.costUsd,
      details: [m.chart_runs({ count: day.runs, n: count(day.runs) })],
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
      : m.caps_summary_none({ count: caps().length });
  };
  const maxProject = () =>
    Math.max(0, ...overview.data.monthByProject.map((p) => p.costUsd));

  return (
    <div class="grid grid-cols-1 gap-4 lg:gap-6">
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <Show when={overview.data.attention.total > 0}>
          <NeedsAttention />
        </Show>
        <QueueCard wide={overview.data.attention.total === 0} />
      </div>
      <Stats>
        <Stat
          label={m.stat_spend()}
          value={cost(totals().cost, totals().lower, usdHeadline)}
          note={
            totals().lower
              ? m.stat_spend_lower()
              : forecast() !== undefined
                ? m.stat_forecast({ amount: usdHeadline(forecast() ?? 0) })
                : tokensCount(totals().tokens)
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
            note={
              overview.data.pendingLearnings > 0
                ? m.stat_pending_hint()
                : undefined
            }
          />
        </Link>
      </Stats>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <Card class="lg:col-span-12">
          <CardHeader
            title={m.chart_cost_title()}
            subtitle={m.chart_cost_subtitle()}
          />
          <CostChart columns={columns()} />
        </Card>
      </div>

      {/* Two columns stacked on their own, so neither leaves a gap per row. */}
      <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-6">
        <div class="grid grid-cols-1 gap-4 lg:col-span-8 lg:gap-6">
          <Card>
            <CardHeader
              title={m.spend_title()}
              subtitle={m.spend_subtitle()}
              actions={
                <ArrowLink to="/usage" search={{ range: "month" }}>
                  {m.nav_usage()}
                </ArrowLink>
              }
            />
            <Show
              when={overview.data.monthByProject.length > 0}
              fallback={<EmptyState title={m.spend_none()} class="py-10" />}
            >
              <div class="px-5 pb-4">
                <table class="w-full table-fixed text-right text-sm tabular">
                  <thead class="border-b border-line text-xs text-ink-3 [&_th]:pb-2 [&_th]:font-medium">
                    <tr>
                      <th scope="col" class="text-left">
                        {m.col_project()}
                      </th>
                      <th scope="col" class="w-20 pl-4 max-sm:hidden">
                        {m.col_runs()}
                      </th>
                      <th scope="col" class="w-24 pl-4 max-sm:hidden">
                        {m.col_findings()}
                      </th>
                      <th scope="col" class="w-24 pl-4 sm:w-28">
                        {m.col_cost()}
                      </th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-line">
                    <For
                      each={overview.data.monthByProject.slice(0, 8)}
                      keyed={(row) => row.path}
                    >
                      {(row) => (
                        <tr>
                          <th scope="row" class="py-2.5 text-left font-normal">
                            <Show
                              when={row().id}
                              fallback={
                                <ProjectPath
                                  path={row().path}
                                  class="text-[13px]"
                                />
                              }
                            >
                              {(id) => (
                                <ProjectLink
                                  id={id()}
                                  path={row().path}
                                  class="text-[13px]"
                                />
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
                          </th>
                          <td class="text-ink-2 max-sm:hidden">
                            {count(row().runs)}
                          </td>
                          <td class="text-ink-2 max-sm:hidden">
                            {count(row().findings)}
                          </td>
                          <td class="font-medium whitespace-nowrap">
                            {cost(row().costUsd, row().costIsLowerBound)}
                          </td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
            </Show>
          </Card>
          <Card class="flex flex-col">
            <CardHeader
              title={m.caps_title()}
              subtitle={caps().length > 0 ? capsSubtitle() : m.caps_subtitle()}
              actions={
                <Show when={caps().length > 3}>
                  <ArrowLink to="/budgets">
                    {m.caps_all({ count: count(caps().length) })}
                  </ArrowLink>
                </Show>
              }
            />
            <div class="flex-1 divide-y divide-line px-5 pb-2">
              <For
                each={caps().slice(0, 3)}
                keyed={(status) => `${status.scope}:${status.name}`}
                fallback={
                  <EmptyState
                    icon={Wallet}
                    title={m.caps_none()}
                    class="py-8"
                  />
                }
              >
                {(status) => <CapMeters status={status()} />}
              </For>
            </div>
          </Card>
        </div>
        <div class="grid grid-cols-1 gap-4 lg:col-span-4 lg:gap-6">
          <LatestReviews />
          <ModelsThisMonth />
          <PendingLearnings />
        </div>
      </div>
    </div>
  );
}

/** The whole queue; beside Needs attention, it fills that card's height. */
function QueueCard(props: { wide: boolean }) {
  const overview = useQuery(() => overviewQuery());
  return (
    <Card
      class={
        props.wide
          ? "flex flex-col lg:col-span-12"
          : "flex flex-col lg:col-span-4"
      }
    >
      <CardHeader
        title={m.queue_title()}
        subtitle={m.queue_subtitle()}
        actions={<ArrowLink to="/runs">{m.nav_runs()}</ArrowLink>}
      />
      <QueueFigures
        summary={overview.data.queue}
        layout={props.wide ? "row" : "column"}
      />
    </Card>
  );
}

/** Recent Runs that failed, hit their budget or were refused by a cap. */
function NeedsAttention() {
  const overview = useQuery(() => overviewQuery());
  return (
    <Card class="self-start lg:col-span-8">
      <CardHeader
        title={m.attention_title()}
        subtitle={m.attention_subtitle()}
        actions={
          <ArrowLink to="/runs" search={{ attention: true }}>
            {m.attention_all({ count: count(overview.data.attention.total) })}
          </ArrowLink>
        }
      />
      <RunList runs={overview.data.attention.runs} />
    </Card>
  );
}

function LatestReviews() {
  const overview = useQuery(() => overviewQuery());
  // An api from before this card sends none; the rest of the Overview still renders.
  const latest = () => overview.data.latestReviews ?? [];
  return (
    <Card>
      <CardHeader
        title={m.latest_title()}
        subtitle={m.latest_subtitle()}
        actions={
          <ArrowLink to="/runs" search={{ state: "completed" }}>
            {m.nav_runs()}
          </ArrowLink>
        }
      />
      <Show
        when={latest().length > 0}
        fallback={<EmptyState title={m.latest_none()} class="py-8" />}
      >
        <RunList runs={latest()} />
      </Show>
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
          <ArrowLink to="/usage" search={{ by: "model", range: "month" }}>
            {m.nav_usage()}
          </ArrowLink>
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
                  {cost(row().costUsd, row().costIsLowerBound)}
                </span>
              </div>
              <div class="mt-1 flex items-center justify-between gap-3 text-xs text-ink-3 tabular">
                <span>{tokensCount(row().tokens)}</span>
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
  const isChanging = useIsChanging();
  const recoverFocus = useRecoverFocus();
  const pending = () => learnings.data.filter((l) => l.state === "pending");
  const accept = (id: number, button: HTMLElement) => {
    const card = button.closest("section");
    const buttons = () => [...(card?.querySelectorAll("button") ?? [])];
    const index = buttons().indexOf(button as HTMLButtonElement);
    action.mutate({ id, action: "accept" }).then(
      () => {
        announce(m.done_accept());
        // The next one takes the accepted one's place; after the last, the link to all.
        recoverFocus(
          () => buttons()[index] ?? buttons().at(-1),
          () => card?.querySelector("a"),
        );
      },
      () => {},
    );
  };
  return (
    <Card class="flex flex-col">
      <CardHeader
        title={m.pending_title()}
        actions={
          <ArrowLink to="/learnings" search={{ state: "pending" }}>
            {m.pending_all()}
          </ArrowLink>
        }
      />
      <CardSection
        fallback={
          <div class="grid gap-3 px-5 pb-5">
            <Skeleton class="h-16" />
            <Skeleton class="h-16" />
          </div>
        }
      >
        <InlineError
          error={action.isError ? action.error : undefined}
          class="mx-5 mb-2"
        />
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
                  <ProjectPath path={ownerOf(learning())} class="min-w-0" />
                  <span class="lg:max-xl:hidden">·</span>
                  <span class="shrink-0 lg:max-xl:hidden">
                    {relative(learning().createdAt)}
                  </span>
                  <Show
                    when={learning().canEdit}
                    fallback={
                      <span
                        class="ml-auto flex shrink-0 items-center gap-1 text-ink-3"
                        title={m.learning_read_only({
                          project: ownerOf(learning()),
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
                      inactive={action.isPending || isChanging(learning())}
                      onClick={(event) =>
                        accept(learning().id, event.currentTarget)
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
      </CardSection>
    </Card>
  );
}
