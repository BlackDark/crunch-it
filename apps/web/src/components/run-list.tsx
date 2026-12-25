import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import { cn } from "../lib/cn.ts";
import { cost, dateTime } from "../lib/format.ts";
import { findingsCount, runKindLabel, stopReasonNote } from "../lib/labels.ts";
import { m } from "../paraglide/messages.js";
import { ChangeRequestTitle } from "./change-request-title.tsx";
import { ProjectPath } from "./project-path.tsx";
import { useQueueReason } from "./queue-reason.tsx";
import { RunStateBadge } from "./run-state.tsx";

/**
 * A part of a Run's meta line: a note, or the Project's path. Its class can
 * hide it together with its separator; a note that may `shrink` truncates
 * before the parts after it.
 */
export type RunMetaPart = { class?: string } & (
  | { text: string; shrink?: boolean }
  | { path: string }
);

/**
 * A Run's two lines, the same in every list: its id and Change Request (its
 * kind where the list is one Change Request's), then the kind and the rest.
 */
export function RunHeading(props: {
  id: number;
  kind: string;
  changeRequest?: { iid: number; title: string | null };
  meta: RunMetaPart[];
}) {
  const parts = (): RunMetaPart[] => [
    ...(props.changeRequest ? [{ text: runKindLabel(props.kind) }] : []),
    ...props.meta,
  ];
  return (
    <>
      <span class="flex min-w-0 items-baseline gap-2">
        <span class="shrink-0 font-mono text-[13px] text-ink-3">
          #{props.id}
        </span>
        <Show
          when={props.changeRequest}
          fallback={
            <span class="truncate text-sm text-ink group-hover:text-accent-ink">
              {runKindLabel(props.kind)}
            </span>
          }
        >
          {(cr) => (
            <ChangeRequestTitle
              iid={cr().iid}
              title={cr().title}
              class="text-sm text-ink group-hover:text-accent-ink"
              iidClass="text-ink-3"
            />
          )}
        </Show>
      </span>
      <span class="mt-0.5 flex min-w-0 items-baseline gap-1.5 overflow-hidden text-xs text-ink-3 tabular">
        <For each={parts()}>
          {(part, index) => (
            <span
              class={cn(
                "flex items-baseline gap-1.5",
                "path" in part
                  ? "min-w-[10ch]"
                  : part.shrink
                    ? "min-w-0 shrink-[99999]"
                    : "shrink-0 whitespace-nowrap",
                part.class,
              )}
            >
              <Show when={index() > 0}>
                <span aria-hidden="true" class="text-ink-3">
                  ·
                </span>
              </Show>
              {"path" in part ? (
                <ProjectPath path={part.path} />
              ) : (
                <span class="truncate">{part.text}</span>
              )}
            </span>
          )}
        </For>
      </span>
    </>
  );
}

type RunRow = {
  /** Shown when the list spans Change Requests. */
  changeRequest?: { iid: number; title: string | null };
  /** Shown when the list spans Projects. */
  project?: { path: string };
  id: number;
  kind: string;
  state: string;
  stopReason: string | null;
  createdAt: string;
  /** Shown when set: who took the Run off the attention list, and when. */
  acknowledgedBy?: string | null;
  acknowledgedAt?: string | null;
  cost: number;
  costIsLowerBound: boolean;
  findings?: number;
};

function RunListRow(props: { run: RunRow }) {
  const queued = useQueueReason(() => props.run);
  const meta = (): RunMetaPart[] => {
    const note = stopReasonNote(props.run.state, props.run.stopReason);
    const reason = queued();
    return [
      ...(note ? [{ text: note, class: "text-ink-2" }] : []),
      ...(reason
        ? [
            {
              text: reason.text,
              class: reason.warn ? "text-warning-ink" : "text-ink-2",
              shrink: true,
            },
          ]
        : []),
      // Phones and narrow cards keep the title, notes and date; the path
      // would crowd them out.
      ...(props.run.project
        ? [
            {
              path: props.run.project.path,
              class: "max-sm:hidden @max-[18rem]:hidden",
            },
          ]
        : []),
      {
        text: dateTime(props.run.createdAt),
        class: "max-sm:min-w-0 max-sm:shrink",
      },
      ...(props.run.acknowledgedAt
        ? [
            {
              text: m.runs_acknowledged_by({
                by: props.run.acknowledgedBy ?? m.author_unknown(),
                at: dateTime(props.run.acknowledgedAt),
              }),
              class: "text-ink-2",
              shrink: true,
            },
          ]
        : []),
      ...((props.run.findings ?? 0) > 0
        ? [{ text: findingsCount(props.run.findings ?? 0) }]
        : []),
    ];
  };
  return (
    <li>
      <Link
        to="/runs/$id"
        params={{ id: String(props.run.id) }}
        class="group focus-inset flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-raised/50"
      >
        <span class="@container min-w-0 flex-1">
          <RunHeading
            id={props.run.id}
            kind={props.run.kind}
            changeRequest={props.run.changeRequest}
            meta={meta()}
          />
        </span>
        <span class="shrink-0 text-right">
          <RunStateBadge state={props.run.state} />
          <span class="mt-1 block text-xs font-medium text-ink tabular">
            {cost(props.run.cost, props.run.costIsLowerBound)}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Runs, newest first, each linking to its page. */
export function RunList(props: { runs: RunRow[] }) {
  return (
    <ul class="divide-y divide-line border-t border-line">
      <For each={props.runs} keyed={(run) => run.id}>
        {(run) => <RunListRow run={run()} />}
      </For>
    </ul>
  );
}
