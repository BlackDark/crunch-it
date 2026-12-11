import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import { cost, dateTime } from "../lib/format.ts";
import {
  changeRequestName,
  findingsCount,
  runKindLabel,
  stopReasonLabel,
} from "../lib/labels.ts";
import { RunStateBadge } from "./run-state.tsx";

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
  cost: number;
  costIsLowerBound: boolean;
  findings?: number;
};

/** Runs, newest first, each linking to its page. */
export function RunList(props: { runs: RunRow[] }) {
  return (
    <ul class="divide-y divide-line border-t border-line">
      <For each={props.runs} keyed={(run) => run.id}>
        {(run) => (
          <li>
            <Link
              to="/runs/$id"
              params={{ id: String(run().id) }}
              class="focus-inset flex items-center gap-3 px-5 py-2.5 text-sm transition-colors hover:bg-raised/50"
            >
              <span class="w-14 shrink-0 font-mono text-[13px] text-ink-3">
                #{run().id}
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex flex-wrap items-center gap-2">
                  <span class="text-ink">{runKindLabel(run().kind)}</span>
                  <RunStateBadge state={run().state} />
                  {/* A reason that repeats the state says nothing new. */}
                  <Show
                    when={
                      run().stopReason !== run().state ? run().stopReason : null
                    }
                  >
                    {(reason) => (
                      <span class="text-xs text-ink-3">
                        {stopReasonLabel(reason())}
                      </span>
                    )}
                  </Show>
                </span>
                <span class="mt-0.5 block truncate text-xs text-ink-3 tabular">
                  <Show when={run().changeRequest}>
                    {(cr) => `${changeRequestName(cr())} · `}
                  </Show>
                  <Show when={run().project}>
                    {(project) => `${project().path} · `}
                  </Show>
                  {dateTime(run().createdAt)}
                  <Show when={(run().findings ?? 0) > 0}>
                    {` · ${findingsCount(run().findings ?? 0)}`}
                  </Show>
                </span>
              </span>
              <span class="shrink-0 font-medium tabular">
                {cost(run().cost, run().costIsLowerBound)}
              </span>
            </Link>
          </li>
        )}
      </For>
    </ul>
  );
}
