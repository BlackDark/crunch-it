import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import { CircleAlert } from "lucide";
import { Errored, For, Loading, Show } from "solid-js";
import { DetailError, Facts } from "../../components/detail.tsx";
import { Icon } from "../../components/icon.tsx";
import { ModelCostView } from "../../components/model-costs.tsx";
import { BackLink, Page, PageHeader } from "../../components/page.tsx";
import { ProjectLink } from "../../components/project-path.tsx";
import { RunStateBadge } from "../../components/run-state.tsx";
import { EmptyLine } from "../../components/states.tsx";
import { Badge } from "../../components/ui/badge.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { queueQuery, runQuery } from "../../lib/api.ts";
import { cost, dateTime, duration } from "../../lib/format.ts";
import {
  changeRequestName,
  runKindLabel,
  stopReasonLabel,
  triggerLabel,
  waitingReasonLabel,
} from "../../lib/labels.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/runs/$id")({
  component: RunPage,
});

const severityTones = {
  critical: "critical",
  high: "critical",
  medium: "warning",
} as const;

const activeStates = ["queued", "retry_wait", "running", "publishing"];

const findingStateLabel = (state: string) =>
  ({ open: m.col_open(), fixed: m.col_fixed(), dismissed: m.col_dismissed() })[
    state
  ] ?? state;

function RunPage() {
  const retry = useRetry();
  return (
    <Page>
      <Errored
        fallback={(error, reset) => (
          <DetailError error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading
          fallback={
            <div class="grid gap-4">
              <Skeleton class="h-16 rounded-card" />
              <Skeleton class="h-40 rounded-card" />
              <Skeleton class="h-56 rounded-card" />
            </div>
          }
        >
          <RunBody />
        </Loading>
      </Errored>
    </Page>
  );
}

/** Why an active Run waits, as the Runs page says it; nothing once it ran. */
function QueueReason(props: { id: number; state: string }) {
  const active = () => activeStates.includes(props.state);
  const queue = useQuery(() => ({
    ...queueQuery(),
    enabled: active(),
    throwOnError: false,
  }));
  const reason = () => {
    if (!active() || !queue.isSuccess) return undefined;
    // The two queries refresh apart: show only a reason that matches the
    // state beside it.
    const running = props.state === "running" || props.state === "publishing";
    const waiting =
      !running && queue.data.waiting.find((run) => run.id === props.id);
    if (waiting)
      return {
        text: waitingReasonLabel(waiting),
        warn: waiting.reason === "worker_lost",
      };
    const onWorker =
      running && queue.data.running.find((run) => run.id === props.id);
    return onWorker
      ? {
          text: onWorker.worker
            ? m.run_on_worker({ worker: onWorker.worker })
            : m.runs_running_subtitle(),
          warn: false,
        }
      : undefined;
  };
  return (
    <Show when={reason()}>
      {(found) => (
        <span
          class={["text-sm", found().warn ? "text-warning-ink" : "text-ink-2"]}
        >
          {found().text}
        </span>
      )}
    </Show>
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
  const facts = () => [
    { label: m.run_trigger(), value: triggers() },
    ...(run.data.stopReason
      ? [
          {
            label: m.run_stop_reason(),
            value: stopReasonLabel(run.data.stopReason),
          },
        ]
      : []),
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
    { label: m.run_created(), value: dateTime(run.data.createdAt) },
    ...(run.data.startedAt
      ? [
          {
            label: retried() ? m.run_started() : m.run_started_first(),
            value: dateTime(run.data.startedAt),
          },
        ]
      : []),
    ...(run.data.finishedAt
      ? [{ label: m.run_finished(), value: dateTime(run.data.finishedAt) }]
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
            <QueueReason id={run.data.id} state={run.data.state} />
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
        <Facts items={facts()} />
        <Show when={run.data.error}>
          {(error) => (
            <Card>
              <CardHeader
                title={m.run_error()}
                subtitle={
                  run.data.errorFromEarlierAttempt
                    ? m.run_error_earlier()
                    : undefined
                }
              />
              <pre class="scrollbar-thin mx-5 mb-5 overflow-x-auto rounded-lg bg-raised p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-ink-2 ring-1 ring-line">
                <Show when={!run.data.errorFromEarlierAttempt}>
                  <Icon
                    icon={CircleAlert}
                    class="mr-1.5 inline size-3.5 text-critical-ink"
                  />
                </Show>
                {error()}
              </pre>
            </Card>
          )}
        </Show>
        <Card>
          <CardHeader title={m.run_findings_title()} />
          <Show
            when={run.data.findings.length > 0}
            fallback={<EmptyLine>{m.run_findings_none()}</EmptyLine>}
          >
            <ul class="divide-y divide-line border-t border-line">
              <For each={run.data.findings} keyed={(f) => f.id}>
                {(finding) => (
                  <li class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-2.5 text-sm">
                    <Badge
                      tone={
                        severityTones[
                          finding().severity as keyof typeof severityTones
                        ] ?? "neutral"
                      }
                    >
                      {finding().severity}
                    </Badge>
                    <span class="min-w-0 flex-1 truncate text-ink">
                      {finding().title ?? finding().category}
                    </span>
                    <span class="font-mono text-xs text-ink-3">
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
            empty={m.run_models_none()}
            oneRun
          />
        </Card>
      </div>
    </>
  );
}
