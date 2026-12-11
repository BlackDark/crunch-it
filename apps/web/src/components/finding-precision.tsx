import { useQuery } from "@tanstack/solid-query";
import { For, Loading, Show } from "solid-js";
import { type PrecisionRow, precisionQuery } from "../lib/api.ts";
import { count, percent } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";
import { EmptyState } from "./states.tsx";
import { Badge } from "./ui/badge.tsx";
import { Card, CardHeader } from "./ui/card.tsx";
import { Skeleton } from "./ui/skeleton.tsx";

/**
 * Published Findings per category and the share people dismissed: a rough
 * precision signal for the selected Projects and range.
 */
export function FindingPrecision(props: {
  since: string;
  until: string;
  project?: number;
  author?: string;
  scope: string;
}) {
  const precision = useQuery(() =>
    precisionQuery({
      since: props.since,
      until: props.until,
      project: props.project,
      author: props.author,
    }),
  );
  return (
    <Card>
      <CardHeader
        title={m.precision_title()}
        subtitle={m.precision_subtitle({ scope: props.scope })}
        actions={<Badge tone="warning">{m.precision_experimental()}</Badge>}
      />
      <Loading fallback={<Skeleton class="mx-5 mb-5 h-24 rounded-lg" />}>
        <Show
          when={precision.data.length > 0}
          fallback={<EmptyState title={m.precision_none()} />}
        >
          <PrecisionTable rows={precision.data} />
        </Show>
      </Loading>
      <p class="border-t border-line px-5 py-3 text-xs text-ink-3">
        {m.precision_caveat()}
      </p>
    </Card>
  );
}

function PrecisionTable(props: { rows: PrecisionRow[] }) {
  return (
    <div class="scrollbar-thin overflow-x-auto">
      <table class="w-full text-sm">
        <thead class="border-y border-line bg-raised/40 text-xs text-ink-3">
          <tr>
            <th scope="col" class="py-2.5 pr-3 pl-5 text-left font-medium">
              {m.col_category()}
            </th>
            <th scope="col" class="px-3 py-2.5 text-right font-medium">
              {m.col_findings()}
            </th>
            <th
              scope="col"
              class="px-3 py-2.5 text-right font-medium max-sm:hidden"
            >
              {m.col_open()}
            </th>
            <th
              scope="col"
              class="px-3 py-2.5 text-right font-medium max-sm:hidden"
            >
              {m.col_fixed()}
            </th>
            {/* Phones keep the share, which says the same at that width. */}
            <th
              scope="col"
              class="px-3 py-2.5 text-right font-medium max-sm:hidden"
            >
              {m.col_dismissed()}
            </th>
            <th scope="col" class="py-2.5 pr-5 pl-3 text-right font-medium">
              {m.col_dismissed_share()}
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-line tabular">
          <For each={props.rows} keyed={(row) => row.category}>
            {(row) => (
              <tr class="transition-colors hover:bg-raised/50">
                <td class="max-w-[16rem] truncate py-2.5 pr-3 pl-5">
                  {row().category}
                </td>
                <td class="px-3 py-2.5 text-right">{count(row().findings)}</td>
                <td class="px-3 py-2.5 text-right text-ink-2 max-sm:hidden">
                  {count(row().open)}
                </td>
                <td class="px-3 py-2.5 text-right text-ink-2 max-sm:hidden">
                  {count(row().fixed)}
                </td>
                <td class="px-3 py-2.5 text-right text-ink-2 max-sm:hidden">
                  {count(row().dismissed)}
                </td>
                <td class="py-2.5 pr-5 pl-3 text-right font-medium">
                  <div class="flex items-center justify-end gap-3">
                    <div
                      class="h-1.5 w-20 rounded-full bg-raised max-md:hidden"
                      aria-hidden="true"
                    >
                      <div
                        class="h-full rounded-full bg-series-1"
                        style={{ width: `${row().dismissedShare * 100}%` }}
                      />
                    </div>
                    <span class="w-12">{percent(row().dismissedShare)}</span>
                  </div>
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}
