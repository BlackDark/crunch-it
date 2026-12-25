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
import { Icon } from "../../components/icon.tsx";
import {
  FilterBar,
  Page,
  PageHeader,
  RangeFilter,
  SilentSkipsToggle,
  toggleClass,
} from "../../components/page.tsx";
import { Pager, useFirstPageWhenPast } from "../../components/pager.tsx";
import {
  ProjectSelect,
  useProjectFilter,
} from "../../components/project-filter.tsx";
import { QueueFigures } from "../../components/queue-figures.tsx";
import {
  RunHeading,
  RunList,
  type RunMetaPart,
} from "../../components/run-list.tsx";
import { RunStateBadge } from "../../components/run-state.tsx";
import {
  CardSection,
  EmptyLine,
  EmptyState,
  ErrorCard,
  FilteredEmptyState,
  InlineError,
} from "../../components/states.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Select } from "../../components/ui/select.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  type FinishedState,
  finishedQuery,
  queueQuery,
  type RunningRun,
  type RunStopReason,
  type WaitingRun,
} from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { useRecoverFocus } from "../../lib/focus.ts";
import { cost, count, duration } from "../../lib/format.ts";
import {
  knownStopReasons,
  runStateLabel,
  stopReasonLabel,
  waitingReasonLabel,
} from "../../lib/labels.ts";
import { ranges, window } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import {
  announceAcknowledged,
  useAcknowledgeRuns,
} from "../../lib/run-actions.ts";
import { m } from "../../paraglide/messages.js";

const states = [
  "completed",
  "skipped",
  "cancelled",
  "superseded",
  "failed",
  "budget_exceeded",
] as const satisfies readonly FinishedState[];

const stopReasons = knownStopReasons as [RunStopReason, ...RunStopReason[]];

export const Route = createFileRoute("/_app/runs/")({
  validateSearch: z.object({
    range: z.enum(ranges).default("7").catch("7"),
    project: z.number().int().optional().catch(undefined),
    state: z.enum(states).optional().catch(undefined),
    stopReason: z.enum(stopReasons).optional().catch(undefined),
    attention: z.boolean().optional().catch(undefined),
    acknowledged: z.boolean().optional().catch(undefined),
    silent: z.boolean().optional().catch(undefined),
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
            <ErrorCard error={error()} retry={() => retry(reset)} />
          )}
        >
          <Loading
            fallback={
              <div class="grid gap-4 lg:gap-6">
                <Skeleton class="h-[136px] rounded-card" />
                <Skeleton class="h-32 rounded-card" />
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
      <Card>
        <CardHeader
          title={m.queue_title()}
          subtitle={`${m.queue_subtitle()} · ${m.runs_refresh()}`}
        />
        <QueueFigures summary={summary()} layout="row" />
      </Card>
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
    </>
  );
}

const elsewhere = (subtitle: string, others: number) =>
  others > 0
    ? `${subtitle} · ${m.runs_elsewhere({ count: count(others) })}`
    : subtitle;

/** The Run's heading, linking to its page. */
function RunLink(props: {
  run: RunningRun | WaitingRun;
  details: RunMetaPart[];
}) {
  return (
    <Link
      to="/runs/$id"
      params={{ id: String(props.run.id) }}
      class="group block min-w-0 flex-1 rounded-sm"
    >
      <RunHeading
        id={props.run.id}
        kind={props.run.kind}
        changeRequest={props.run.changeRequest}
        meta={[{ path: props.run.project.path }, ...props.details]}
      />
    </Link>
  );
}

function RunningRow(props: { run: RunningRun }) {
  return (
    <li class="flex items-center gap-x-3 gap-y-1 px-5 py-2.5 max-sm:flex-wrap">
      <RunLink
        run={props.run}
        details={
          props.run.worker
            ? [
                {
                  text: m.runs_worker({ worker: props.run.worker }),
                  // Phones keep the path; the worker waits for wider screens.
                  class: "max-sm:hidden",
                },
              ]
            : []
        }
      />
      {/* Phones: a line of its own, so the title keeps the width. */}
      <div class="shrink-0 text-right max-sm:flex max-sm:basis-full max-sm:items-center max-sm:justify-between">
        <RunStateBadge state={props.run.state} />
        <div class="mt-1 text-xs text-ink-2 tabular max-sm:mt-0">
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
          <RunLink run={props.run} details={[]} />
          <p
            class={[
              "mt-1 text-xs",
              props.run.reason === "worker_lost"
                ? "text-warning-ink"
                : "text-ink-2",
            ]}
          >
            {waitingReasonLabel(props.run)}
            {/* Phones: the time joins this line, leaving the title room. */}
            <span class="text-ink-3 tabular sm:hidden"> · {when()}</span>
          </p>
          <Show when={props.run.error}>
            {(error) => (
              <p
                class="mt-1 flex items-center gap-1.5 text-xs text-ink-3"
                title={error()}
              >
                <Icon
                  icon={CircleAlert}
                  class="size-3 shrink-0 text-critical-ink"
                />
                <span class="shrink-0">{m.runs_last_error()}</span>
                <span class="truncate font-mono">{error()}</span>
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
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const projects = useProjectFilter(() => search().project);
  const showAuthors = useShowAuthors();
  const author = () => (showAuthors() ? search().author : undefined);
  const query = () => ({
    ...window(search().range),
    project: projects.id(),
    author: author(),
    state: search().state,
    stopReason: search().stopReason,
    attention: search().attention === true,
    acknowledged: search().attention === true && search().acknowledged === true,
    silent: search().silent === true,
    page: search().page,
  });
  const acknowledge = useAcknowledgeRuns();
  const editable = () =>
    new Set(
      projects
        .projects()
        .filter((p) => p.canEdit)
        .map((p) => p.id),
    );
  /** The listed Runs this viewer may acknowledge, or take back with the toggle on. */
  const actionable = () =>
    list.isSuccess
      ? list.data.rows
          .filter((run) => editable().has(run.project.id))
          .map((run) => run.id)
      : [];
  const list = useQuery(() => finishedQuery(query()));
  const recoverFocus = useRecoverFocus();
  let acknowledgedToggle: HTMLButtonElement | undefined;
  const acknowledgeShown = () => {
    const ids = actionable();
    const acknowledged = !search().acknowledged;
    acknowledge.mutate({ ids, acknowledged }).then(
      () => {
        announceAcknowledged(ids.length, acknowledged);
        recoverFocus(() => acknowledgedToggle);
      },
      () => {},
    );
  };
  const filtered = () =>
    Boolean(
      projects.id() !== undefined ||
        search().state ||
        search().stopReason ||
        search().attention ||
        search().silent ||
        author(),
    );
  // Every filter starts again on the first page.
  const filter = (change: Record<string, unknown>, replace = false) =>
    navigate({
      search: (prev) => ({ ...prev, page: 1, ...change }),
      replace,
      resetScroll: false,
    });
  useFirstPageWhenPast(
    () => search().page,
    list,
    () => filter({}, true),
  );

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
          class="max-sm:basis-full! aria-pressed:bg-critical/10 aria-pressed:ring-critical/30"
          onClick={() =>
            filter({
              attention: search().attention ? undefined : true,
              acknowledged: undefined,
            })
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
        <Show when={search().attention}>
          <Button
            variant="secondary"
            aria-pressed={search().acknowledged ? "true" : "false"}
            ref={(el) => (acknowledgedToggle = el)}
            class={toggleClass}
            onClick={() =>
              filter({ acknowledged: search().acknowledged ? undefined : true })
            }
          >
            {m.runs_acknowledged()}
          </Button>
          <Show when={actionable().length > 0}>
            <Button
              variant="secondary"
              class="max-sm:basis-full!"
              inactive={acknowledge.isPending}
              onClick={acknowledgeShown}
            >
              {search().acknowledged
                ? m.runs_unacknowledge_shown({ count: actionable().length })
                : m.runs_acknowledge_shown({ count: actionable().length })}
            </Button>
          </Show>
          <InlineError
            error={acknowledge.isError ? acknowledge.error : undefined}
            class="max-sm:basis-full!"
          />
        </Show>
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
        <SilentSkipsToggle
          value={search().silent === true}
          onChange={(silent) => filter({ silent: silent || undefined })}
        />
      </FilterBar>
      <div class="px-5">
        <AuthorNotice author={author()} />
      </div>
      <CardSection fallback={<Skeleton class="mx-5 mb-5 h-96 rounded-lg" />}>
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
                      acknowledged: undefined,
                      silent: undefined,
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
                project: projects.id() === undefined ? run.project : undefined,
              }))}
            />
            <Pager
              total={list.data.total}
              pageSize={list.data.pageSize}
              page={search().page}
              onPage={(page) => filter({ page })}
            />
          </Show>
        </div>
      </CardSection>
    </Card>
  );
}
