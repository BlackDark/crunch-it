import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import { ChevronLeft, CircleAlert } from "lucide";
import { Errored, For, Loading, Show } from "solid-js";
import { Page, PageHeader } from "../../components/app-shell.tsx";
import { DetailError, Facts } from "../../components/detail.tsx";
import { Icon } from "../../components/icon.tsx";
import { ModelCostView } from "../../components/model-costs.tsx";
import { RunStateBadge } from "../../components/run-state.tsx";
import { EmptyState } from "../../components/states.tsx";
import { Badge } from "../../components/ui/badge.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { runQuery } from "../../lib/api.ts";
import { dateTime, duration, usd } from "../../lib/format.ts";
import {
  changeRequestName,
  runKindLabel,
  stopReasonLabel,
  triggerLabel,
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

const findingStateLabel = (state: string) =>
  ({ open: m.col_open(), fixed: m.col_fixed(), dismissed: m.col_dismissed() })[
    state
  ] ?? state;

function RunPage() {
  const retry = useRetry();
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
  const when = (value: string | null) => (value ? dateTime(value) : "–");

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
          <Link
            to="/change-requests/$id"
            params={{ id: String(run.data.changeRequest.id) }}
            class="mb-3 inline-flex max-w-full items-center gap-1 text-[13px] font-medium text-ink-2 hover:text-ink"
          >
            <Icon icon={ChevronLeft} class="size-3.5 shrink-0" />
            <span class="truncate">
              {changeRequestName(run.data.changeRequest)}
            </span>
          </Link>
          <PageHeader
            title={m.run_title({ id: String(run.data.id) })}
            subtitle={`${runKindLabel(run.data.kind)} · ${run.data.project.path}`}
          >
            <RunStateBadge state={run.data.state} />
          </PageHeader>
          <div class="grid grid-cols-1 gap-4 lg:gap-6">
            <Facts
              items={[
                { label: m.run_trigger(), value: triggers() },
                {
                  label: m.run_stop_reason(),
                  value: run.data.stopReason
                    ? stopReasonLabel(run.data.stopReason)
                    : "–",
                },
                {
                  label: m.run_attempts(),
                  value: `${run.data.attempt} / ${run.data.maxAttempts}`,
                },
                {
                  label: m.run_cost(),
                  value: `${run.data.totalIsLowerBound ? "≥ " : ""}${usd(run.data.totalCost)}`,
                },
                { label: m.run_created(), value: when(run.data.createdAt) },
                { label: m.run_started(), value: when(run.data.startedAt) },
                { label: m.run_finished(), value: when(run.data.finishedAt) },
                {
                  label: m.run_duration(),
                  value:
                    run.data.durationMs === null
                      ? "–"
                      : duration(run.data.durationMs),
                  note: m.run_duration_note(),
                },
              ]}
            />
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
                fallback={
                  <EmptyState title={m.run_findings_none()} class="py-8" />
                }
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
                subtitle={m.run_models_subtitle()}
              />
              <ModelCostView
                by="model"
                rows={run.data.models}
                pairs={run.data.pairs}
              />
            </Card>
          </div>
        </Loading>
      </Errored>
    </Page>
  );
}
