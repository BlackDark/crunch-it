import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import type { IconNode } from "lucide";
import { CircleAlert, Info } from "lucide";
import { For, type ParentProps, Show } from "solid-js";
import { DetailPage, Facts } from "../../components/detail.tsx";
import { Icon } from "../../components/icon.tsx";
import { ModelCostView } from "../../components/model-costs.tsx";
import { ArrowLink, BackLink, PageHeader } from "../../components/page.tsx";
import { ProjectLink } from "../../components/project-path.tsx";
import { QueueReason } from "../../components/queue-reason.tsx";
import { RunStateBadge, SeverityBadge } from "../../components/run-state.tsx";
import { EmptyLine, InlineError } from "../../components/states.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { activeRunStates, runQuery } from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { cost, date, duration, sameDay, time } from "../../lib/format.ts";
import {
  changeRequestName,
  runKindLabel,
  spendCapStopReasons,
  stopReasonLabel,
  stopReasonNote,
  stopReasonWhy,
  triggerLabel,
} from "../../lib/labels.ts";
import {
  announceAcknowledged,
  useAcknowledgeRuns,
} from "../../lib/run-actions.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/runs/$id")({
  component: RunPage,
});

const findingStateLabel = (state: string) =>
  ({ open: m.col_open(), fixed: m.col_fixed(), dismissed: m.col_dismissed() })[
    state
  ] ?? state;

function RunPage() {
  const params = Route.useParams();
  return (
    <DetailPage
      back={<BackLink to="/runs">{m.runs_title()}</BackLink>}
      title={m.run_title({ id: params().id })}
      notFound={m.run_not_found({ id: params().id })}
    >
      <RunBody />
    </DetailPage>
  );
}

/**
 * A moment, with its date only where the moment before was another day.
 * It wraps between date and time, never inside either.
 */
function Moment(props: { value: string; after?: string }) {
  return (
    <time datetime={props.value}>
      <Show
        when={props.after === undefined || !sameDay(props.value, props.after)}
      >
        <span class="whitespace-nowrap">{date(props.value)}</span>,{" "}
      </Show>
      <span class="whitespace-nowrap">{time(props.value)}</span>
    </time>
  );
}

function RunBody() {
  const params = Route.useParams();
  const run = useQuery(() => runQuery(Number(params().id)));
  // Without notes that asked for it, a review Run follows a Change Request
  // event and a cleanup Run a merge or close.
  const triggers = () =>
    run.data.triggers.length > 0
      ? [...new Set(run.data.triggers)].map(triggerLabel).join(", ")
      : run.data.kind === "cleanup"
        ? m.trigger_cleanup()
        : m.trigger_event();
  const retried = () => run.data.attempt > 1;
  // Only what applies: a skipped Run never started, so it has no attempts,
  // start or duration to show.
  const why = () => stopReasonWhy(run.data.stopReason);
  const stopNote = () =>
    why() ? undefined : stopReasonNote(run.data.state, run.data.stopReason);
  // A Run stopped short shows no empty Findings or model cards.
  const showEmpty = () => why() === undefined;
  const facts = () => [
    { label: m.run_trigger(), value: triggers() },
    ...(stopNote() ? [{ label: m.run_stop_reason(), value: stopNote() }] : []),
    ...(retried() || run.data.state === "retry_wait"
      ? [
          {
            label: m.run_attempts(),
            value: `${run.data.attempt} / ${run.data.maxAttempts}`,
          },
        ]
      : []),
    {
      label: m.run_cost(),
      value: cost(run.data.totalCost, run.data.totalIsLowerBound),
    },
    { label: m.run_created(), value: <Moment value={run.data.createdAt} /> },
    ...(run.data.startedAt
      ? [
          {
            label: retried() ? m.run_started() : m.run_started_first(),
            value: (
              <Moment value={run.data.startedAt} after={run.data.createdAt} />
            ),
          },
        ]
      : []),
    ...(run.data.finishedAt
      ? [
          {
            label: m.run_finished(),
            value: (
              <Moment
                value={run.data.finishedAt}
                after={run.data.startedAt ?? run.data.createdAt}
              />
            ),
          },
        ]
      : []),
    ...(run.data.durationMs !== null
      ? [
          {
            label: m.run_duration(),
            value: duration(run.data.durationMs),
            note: retried() ? m.run_duration_note() : undefined,
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        back={
          <BackLink
            to="/change-requests/$id"
            params={{ id: String(run.data.changeRequest.id) }}
          >
            {changeRequestName(run.data.changeRequest)}
          </BackLink>
        }
        title={m.run_title({ id: String(run.data.id) })}
        badge={
          <>
            <RunStateBadge state={run.data.state} />
            <QueueReason
              id={run.data.id}
              state={run.data.state}
              class="text-sm"
            />
          </>
        }
        subtitle={
          <span class="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            {runKindLabel(run.data.kind)}
            <span aria-hidden="true">·</span>
            <ProjectLink
              id={run.data.project.id}
              path={run.data.project.path}
            />
          </span>
        }
      />
      <div class="grid grid-cols-1 gap-4 lg:gap-6">
        <Show when={run.data.state !== "budget_exceeded" && run.data.error}>
          {(error) => (
            <RunError
              error={error()}
              state={run.data.state}
              earlier={run.data.errorFromEarlierAttempt}
            />
          )}
        </Show>
        <Show when={why()}>
          {(text) => (
            <RunStop
              reason={run.data.stopReason ?? ""}
              why={text()}
              cap={run.data.state === "budget_exceeded" ? run.data.error : null}
              project={run.data.project}
            />
          )}
        </Show>
        <Show when={run.data.attention}>
          {(attention) => (
            <RunAttention id={run.data.id} attention={attention()} />
          )}
        </Show>
        <Facts items={facts()} />
        <Show when={showEmpty() || run.data.findings.length > 0}>
          <Card>
            <CardHeader title={m.run_findings_title()} />
            <Show
              when={run.data.findings.length > 0}
              fallback={
                <EmptyLine>
                  {activeRunStates.includes(run.data.state)
                    ? m.run_findings_pending()
                    : m.run_findings_none()}
                </EmptyLine>
              }
            >
              <ul class="divide-y divide-line border-t border-line">
                <For each={run.data.findings} keyed={(f) => f.id}>
                  {(finding) => (
                    <li class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-2.5 text-sm">
                      {/* On phones the title wraps beside the badge, the rest below. */}
                      <SeverityBadge severity={finding().severity} />
                      <Show
                        when={finding().title}
                        fallback={
                          <span class="min-w-0 flex-1 text-ink-3 italic wrap-anywhere max-sm:basis-[calc(100%-6rem)] sm:truncate sm:pr-0.5">
                            {m.finding_untitled({
                              category: finding().category,
                            })}
                          </span>
                        }
                      >
                        {(title) => (
                          <span
                            class="min-w-0 flex-1 text-ink wrap-anywhere max-sm:basis-[calc(100%-6rem)] sm:truncate"
                            title={title()}
                          >
                            {title()}
                          </span>
                        )}
                      </Show>
                      <span
                        class="min-w-0 max-w-full font-mono text-xs text-ink-3 max-sm:break-all sm:max-w-1/2 sm:truncate"
                        title={`${finding().path}:${finding().line}`}
                      >
                        {finding().path}:{finding().line}
                      </span>
                      <span class="text-xs text-ink-2">
                        {findingStateLabel(finding().state)}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Card>
        </Show>
        <Show when={showEmpty() || run.data.models.length > 0}>
          <Card>
            <CardHeader
              title={m.models_title()}
              subtitle={
                run.data.models.length > 0 ? m.run_models_subtitle() : undefined
              }
            />
            <ModelCostView
              by="model"
              rows={run.data.models}
              pairs={run.data.pairs}
              empty={
                activeRunStates.includes(run.data.state)
                  ? m.run_models_pending()
                  : m.run_models_none()
              }
              oneRun
            />
          </Card>
        </Show>
      </div>
    </>
  );
}

const tones = {
  critical: {
    box: "bg-critical/10 ring-critical/30",
    head: "text-critical-ink",
  },
  warning: { box: "bg-warning/10 ring-warning/30", head: "text-warning-ink" },
  neutral: { box: "bg-raised ring-line", head: "text-ink" },
};

/** Whether someone handled this Run that needs attention, and the button to say so or take it back. */
function RunAttention(props: {
  id: number;
  attention: {
    acknowledgedAt: string | null;
    acknowledgedBy: string | null;
    canAcknowledge: boolean;
  };
}) {
  const acknowledge = useAcknowledgeRuns();
  const done = () => props.attention.acknowledgedAt !== null;
  const toggle = () => {
    const acknowledged = !done();
    acknowledge.mutate({ ids: [props.id], acknowledged }).then(
      () => announceAcknowledged(1, acknowledged),
      () => {},
    );
  };
  return (
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-card px-4 py-3 ring-1 ring-line ring-inset sm:px-5">
      <p class="text-sm text-ink-2">
        {done()
          ? m.run_acknowledged({
              by: props.attention.acknowledgedBy ?? m.author_unknown(),
              at: date(props.attention.acknowledgedAt ?? ""),
            })
          : m.run_needs_attention()}
      </p>
      <Show when={props.attention.canAcknowledge}>
        <Button size="sm" inactive={acknowledge.isPending} onClick={toggle}>
          {done() ? m.run_acknowledge_undo() : m.run_acknowledge()}
        </Button>
      </Show>
      <InlineError
        error={acknowledge.isError ? acknowledge.error : undefined}
        class="basis-full"
      />
    </div>
  );
}

/** A note above the Run's facts: why it failed or stopped. */
function RunNotice(
  props: ParentProps<{
    tone: keyof typeof tones;
    icon: IconNode;
    title: string;
  }>,
) {
  return (
    <section
      class={cn(
        "rounded-card px-4 py-3 ring-1 ring-inset sm:px-5",
        tones[props.tone].box,
      )}
    >
      <h2
        class={cn(
          "flex items-center gap-2 text-sm font-semibold",
          tones[props.tone].head,
        )}
      >
        <Icon icon={props.icon} class="size-4 shrink-0" />
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

/**
 * The Run's error: critical once it failed, a warning while it waits to
 * retry, and a quiet note from an earlier attempt it went on after.
 */
function RunError(props: { error: string; state: string; earlier: boolean }) {
  const shape = () =>
    props.earlier
      ? { tone: "neutral" as const, title: m.run_error_earlier_title() }
      : props.state === "failed"
        ? { tone: "critical" as const, title: m.run_error() }
        : { tone: "warning" as const, title: m.run_error_last() };
  return (
    <RunNotice tone={shape().tone} icon={CircleAlert} title={shape().title}>
      <Show when={props.earlier}>
        <p class="mt-1 text-[13px] text-ink-2">{m.run_error_earlier()}</p>
      </Show>
      <pre class="scrollbar-thin mt-2 overflow-x-auto font-mono text-xs leading-5 whitespace-pre-wrap text-ink">
        {props.error}
      </pre>
    </RunNotice>
  );
}

/** Why a Run stopped short, with the Project's caps a spend cap points at. */
function RunStop(props: {
  reason: string;
  why: string;
  /** The cap a `budget_exceeded` Run reached, for a Maintainer. */
  cap: string | null;
  project: { id: number; path: string };
}) {
  return (
    <RunNotice tone="neutral" icon={Info} title={stopReasonLabel(props.reason)}>
      <p class="mt-1 text-sm text-ink-2">{props.why}</p>
      <Show when={props.cap}>
        {(cap) => <p class="mt-1 font-mono text-xs text-ink">{cap()}</p>}
      </Show>
      <Show when={spendCapStopReasons.has(props.reason)}>
        <ArrowLink
          to="/projects/$id"
          params={{ id: String(props.project.id) }}
          hash="caps"
          class="mt-2 w-fit"
        >
          {m.why_caps_link({ project: props.project.path })}
        </ArrowLink>
      </Show>
    </RunNotice>
  );
}
