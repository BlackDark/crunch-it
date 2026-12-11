import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import { CircleAlert, X } from "lucide";
import { Errored, For, Loading, Show } from "solid-js";
import { z } from "zod";
import {
  AuthorNotice,
  AuthorSelect,
  useShowAuthors,
} from "../../components/author-filter.tsx";
import { ChangeRequestTitle } from "../../components/change-request-title.tsx";
import { Icon } from "../../components/icon.tsx";
import {
  FilterBar,
  Page,
  PageHeader,
  RangeFilter,
} from "../../components/page.tsx";
import { Pager } from "../../components/pager.tsx";
import { RunList } from "../../components/run-list.tsx";
import { RunStateBadge } from "../../components/run-state.tsx";
import { Stat } from "../../components/stat.tsx";
import {
  EmptyLine,
  EmptyState,
  ErrorState,
  FilteredEmptyState,
} from "../../components/states.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Select } from "../../components/ui/select.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  type FinishedState,
  finishedQuery,
  projectsQuery,
  queueQuery,
  type RunningRun,
  type RunStopReason,
  type WaitingRun,
} from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { cost, count, duration } from "../../lib/format.ts";
import {
  runKindLabel,
  runStateLabel,
  stopReasonLabel,
  waitingReasonLabel,
} from "../../lib/labels.ts";
import { ranges, window } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

const states = [
  "completed",
  "skipped",
  "cancelled",
  "superseded",
  "failed",
  "budget_exceeded",
] as const satisfies readonly FinishedState[];

const stopReasons = [
  "draft",
  "paused",
  "fork",
  "authorised_head_moved",
  "ignored_author",
  "ignored_label",
  "low_role_author",
  "size_cap",
  "diff_too_large",
  "daily_cap",
  "monthly_cap",
  "group_daily_cap",
  "group_monthly_cap",
  "hourly_cap",
  "budget_exceeded",
  "cancelled",
  "error",
  "head_not_in_merge_request",
  "head_moved_before_drafts",
  "head_moved_before_bulk_publish",
] as const satisfies readonly RunStopReason[];

export const Route = createFileRoute("/_app/runs/")({
  validateSearch: z.object({
    range: z.enum(ranges).default("7").catch("7"),
    project: z.number().int().optional().catch(undefined),
    state: z.enum(states).optional().catch(undefined),
    stopReason: z.enum(stopReasons).optional().catch(undefined),
    attention: z.boolean().optional().catch(undefined),
    author: z.string().min(1).optional().catch(undefined),
    page: z.number().int().positive().default(1).catch(1),
  }),
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(queueQuery());
  },
  component: RunsPage,
});

function RunsPage() {
  const retry = useRetry();
  return (
    <Page>
      <PageHeader title={m.runs_title()} subtitle={m.runs_subtitle()} />
      <div class="grid grid-cols-1 gap-4 lg:gap-6">
        <Errored
          fallback={(error, reset) => (
            <ErrorState error={error()} retry={() => retry(reset)} />
          )}
        >
          <Loading
            fallback={
              <div class="grid gap-4 lg:gap-6">
                <Skeleton class="h-[104px] rounded-card" />
                <Skeleton class="h-64 rounded-card" />
              </div>
            }
          >
            <ActiveRuns />
          </Loading>
        </Errored>
        <FinishedRuns />
      </div>
    </Page>
  );
}

function ActiveRuns() {
  const queue = useQuery(() => queueQuery());
  const summary = () => queue.data.summary;
  return (
    <>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:gap-4">
        <Stat
          label={m.queue_running()}
          value={count(summary().running)}
          note={m.queue_subtitle()}
        />
        <Stat
          label={m.queue_waiting()}
          value={count(summary().waiting)}
          note={m.queue_subtitle()}
        />
        <div class="max-sm:col-span-2">
          <Stat
            label={m.queue_oldest()}
            value={
              summary().oldestWaitMs === null
                ? m.placeholder()
                : duration(summary().oldestWaitMs ?? 0)
            }
            note={m.runs_refresh()}
          />
        </div>
      </div>
      <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 lg:gap-6">
        <Card>
          <CardHeader
            title={m.runs_running()}
            subtitle={elsewhere(
              m.runs_running_subtitle(),
              queue.data.runningElsewhere,
            )}
          />
          <Show
            when={queue.data.running.length > 0}
            fallback={<EmptyLine>{m.runs_running_none()}</EmptyLine>}
          >
            <ul class="divide-y divide-line border-t border-line">
              <For each={queue.data.running} keyed={(run) => run.id}>
                {(run) => <RunningRow run={run()} />}
              </For>
            </ul>
          </Show>
        </Card>
        <Card>
          <CardHeader
            title={m.runs_waiting()}
            subtitle={elsewhere(
              m.runs_waiting_subtitle(),
              queue.data.waitingElsewhere,
            )}
          />
          <Show
            when={queue.data.waiting.length > 0}
            fallback={<EmptyLine>{m.runs_waiting_none()}</EmptyLine>}
          >
            <ul class="divide-y divide-line border-t border-line">
              <For each={queue.data.waiting} keyed={(run) => run.id}>
                {(run) => <WaitingRow run={run()} />}
              </For>
            </ul>
          </Show>
        </Card>
      </div>
    </>
  );
}

const elsewhere = (subtitle: string, others: number) =>
  others > 0
    ? `${subtitle} · ${m.runs_elsewhere({ count: count(others) })}`
    : subtitle;

/** The Run's id, its Change Request and what it is, linking to its page. */
function RunHeading(props: {
  run: RunningRun | WaitingRun;
  details: string[];
}) {
  return (
    <Link
      to="/runs/$id"
      params={{ id: String(props.run.id) }}
      class="group block min-w-0 flex-1 rounded-sm"
    >
      <span class="flex items-baseline gap-2">
        <span class="shrink-0 font-mono text-[13px] text-ink-3">
          #{props.run.id}
        </span>
        <ChangeRequestTitle
          iid={props.run.changeRequest.iid}
          title={props.run.changeRequest.title}
          class="text-sm text-ink group-hover:text-accent-ink"
          iidClass="text-ink-3"
        />
      </span>
      <span class="mt-0.5 block truncate text-xs text-ink-3">
        {[
          runKindLabel(props.run.kind),
          props.run.project.path,
          ...props.details,
        ].join(" · ")}
      </span>
    </Link>
  );
}

function RunningRow(props: { run: RunningRun }) {
  return (
    <li class="flex items-center gap-3 px-5 py-2.5">
      <RunHeading
        run={props.run}
        details={
          props.run.worker ? [m.runs_worker({ worker: props.run.worker })] : []
        }
      />
      <div class="shrink-0 text-right">
        <RunStateBadge state={props.run.state} />
        <div class="mt-1 text-xs text-ink-2 tabular">
          {props.run.elapsedMs === null ? "" : duration(props.run.elapsedMs)}
          {" · "}
          {m.runs_so_far({
            cost: cost(props.run.cost, props.run.costIsLowerBound),
          })}
        </div>
      </div>
    </li>
  );
}

function WaitingRow(props: { run: WaitingRun }) {
  const when = () =>
    props.run.dueInMs !== null
      ? m.runs_due_in({ duration: duration(props.run.dueInMs) })
      : m.runs_waited({ duration: duration(props.run.waitedMs ?? 0) });
  return (
    <li>
      <Show when={props.run.hiddenAhead > 0}>
        <p class="bg-raised/40 px-5 py-1.5 text-xs text-ink-3">
          {m.runs_hidden_ahead({
            count: props.run.hiddenAhead,
            n: count(props.run.hiddenAhead),
          })}
        </p>
      </Show>
      <div class="flex items-center gap-3 px-5 py-2.5">
        <span
          class="w-7 shrink-0 text-center text-sm font-semibold tabular text-ink-2"
          title={m.runs_waiting_subtitle()}
        >
          {props.run.position ?? m.placeholder()}
        </span>
        <div class="min-w-0 flex-1">
          <RunHeading run={props.run} details={[]} />
          <p
            class={[
              "mt-1 text-xs",
              props.run.reason === "worker_lost"
                ? "text-warning-ink"
                : "text-ink-2",
            ]}
          >
            {waitingReasonLabel(props.run)}
            {props.run.state === "publishing"
              ? ` · ${runStateLabel(props.run.state)}`
              : ""}
            {/* Phones: the time joins this line, leaving the title room. */}
            <span class="text-ink-3 tabular sm:hidden"> · {when()}</span>
          </p>
          <Show when={props.run.error}>
            {(error) => (
              <p
                class="mt-1 flex items-center gap-1.5 truncate font-mono text-xs text-ink-3"
                title={error()}
              >
                <Icon
                  icon={CircleAlert}
                  class="size-3 shrink-0 text-critical-ink"
                />
                <span class="truncate">{error()}</span>
              </p>
            )}
          </Show>
        </div>
        <span class="shrink-0 text-xs text-ink-2 tabular max-sm:hidden">
          {when()}
        </span>
      </div>
    </li>
  );
}

function FinishedRuns() {
  const retry = useRetry();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const projects = useQuery(() => projectsQuery());
  const project = () => projects.data?.find((p) => p.id === search().project);
  const showAuthors = useShowAuthors();
  const author = () => (showAuthors() ? search().author : undefined);
  const query = () => ({
    ...window(search().range),
    project: project()?.id,
    author: author(),
    state: search().state,
    stopReason: search().stopReason,
    attention: search().attention === true,
    page: search().page,
  });
  const list = useQuery(() => finishedQuery(query()));
  const filtered = () =>
    Boolean(
      project() !== undefined ||
        search().state ||
        search().stopReason ||
        search().attention ||
        author(),
    );
  // Every filter starts again on the first page.
  const filter = (change: Record<string, unknown>) =>
    navigate({ search: (prev) => ({ ...prev, ...change, page: 1 }) });

  return (
    <Card>
      {/* The range sits beside the title, so the filters fit one row. */}
      <CardHeader
        title={m.runs_finished()}
        class="items-center"
        actions={
          <span class="max-sm:hidden">
            <RangeFilter
              value={search().range}
              onChange={(range) => filter({ range })}
            />
          </span>
        }
      />
      <FilterBar
        class="mb-0 px-5 pb-4 sm:justify-start"
        rangeClass="sm:hidden"
        range={
          <RangeFilter
            value={search().range}
            onChange={(range) => filter({ range })}
          />
        }
      >
        <Button
          variant="secondary"
          aria-pressed={search().attention ? "true" : "false"}
          class="col-span-2 aria-pressed:bg-critical/10 aria-pressed:ring-critical/30"
          onClick={() =>
            filter({ attention: search().attention ? undefined : true })
          }
        >
          <Icon
            icon={CircleAlert}
            class={cn(
              "size-3.5",
              search().attention ? "text-critical-ink" : "text-ink-3",
            )}
          />
          {m.runs_attention()}
          <Show when={search().attention}>
            <Icon icon={X} class="size-3.5 text-ink-3" />
          </Show>
        </Button>
        <Select
          label={m.col_state()}
          value={search().state ?? "all"}
          onChange={(value) =>
            filter({ state: value === "all" ? undefined : value })
          }
          options={[
            { value: "all", label: m.runs_state_all() },
            ...states.map((state) => ({
              value: state,
              label: runStateLabel(state),
            })),
          ]}
          class="w-full sm:w-40"
        />
        <Select
          label={m.run_stop_reason()}
          value={search().stopReason ?? "all"}
          onChange={(value) =>
            filter({ stopReason: value === "all" ? undefined : value })
          }
          options={[
            { value: "all", label: m.runs_stop_all() },
            ...stopReasons.map((reason) => ({
              value: reason,
              label: stopReasonLabel(reason),
            })),
          ]}
          class="w-full sm:w-44"
        />
        <Select
          label={m.col_project()}
          value={String(project()?.id ?? "all")}
          onChange={(value) =>
            filter({ project: value === "all" ? undefined : Number(value) })
          }
          options={[
            { value: "all", label: m.all_projects() },
            ...(projects.data ?? []).map((p) => ({
              value: String(p.id),
              label: p.path,
              mono: true,
            })),
          ]}
          class="w-full sm:w-48"
        />
        <AuthorSelect
          {...window(search().range)}
          value={author()}
          onChange={(value) => filter({ author: value })}
        />
      </FilterBar>
      <div class="px-5">
        <AuthorNotice author={author()} />
      </div>
      <Errored
        fallback={(error, reset) => (
          <ErrorState error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading fallback={<Skeleton class="mx-5 mb-5 h-96 rounded-lg" />}>
          <div
            class={[
              "transition-opacity",
              { "opacity-60": list.isFetching && !list.isLoading },
            ]}
          >
            <Show
              when={list.data.rows.length > 0}
              fallback={
                <Show
                  when={filtered()}
                  fallback={<EmptyState title={m.runs_finished_none()} />}
                >
                  <FilteredEmptyState
                    title={m.runs_finished_none_filtered()}
                    onClear={() =>
                      filter({
                        project: undefined,
                        state: undefined,
                        stopReason: undefined,
                        attention: undefined,
                        author: undefined,
                      })
                    }
                  />
                </Show>
              }
            >
              <RunList
                runs={list.data.rows.map((run) => ({
                  ...run,
                  project: project() === undefined ? run.project : undefined,
                }))}
              />
              <Pager
                total={list.data.total}
                pageSize={list.data.pageSize}
                page={search().page}
                onPage={(page) =>
                  navigate({ search: (prev) => ({ ...prev, page }) })
                }
              />
            </Show>
          </div>
        </Loading>
      </Errored>
    </Card>
  );
}
