import { useQuery } from "@tanstack/solid-query";
import { ChevronRight } from "lucide";
import { createSignal, For, Show } from "solid-js";
import {
  cacheReadShare,
  type ModelRow,
  modelsQuery,
  type UsageWindow,
} from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import { cost, count, percent } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { CardSection, EmptyLine, EmptyState } from "./states.tsx";
import { TokenTotal } from "./token-total.tsx";
import { Badge } from "./ui/badge.tsx";
import { Card, CardHeader } from "./ui/card.tsx";
import { Skeleton } from "./ui/skeleton.tsx";

type ModelGrouping = "model" | "purpose";

const purposeLabel = (purpose: string) =>
  ({
    review: m.purpose_review(),
    walkthrough: m.purpose_walkthrough(),
    reply: m.purpose_reply(),
  })[purpose] ?? m.purpose_unknown();

/** A model without a price has calls but no cost; it has no share of spend. */
const unpriced = (row: ModelRow) =>
  row.cost_usd === 0 && row.cost_is_lower_bound;

const keyOf = (row: ModelRow, by: ModelGrouping) =>
  (by === "model" ? row.model : row.purpose) ?? "";

/**
 * Cost per model or per Purpose of a range, each row opening into the other
 * one. Runs come from the grouped rows: one Run can call several models, so
 * they do not add up from the pairs.
 */
export function ModelCostTable(props: UsageWindow & { by: ModelGrouping }) {
  const top = useQuery(() =>
    modelsQuery({
      since: props.since,
      until: props.until,
      project: props.project,
      author: props.author,
      by: props.by,
    }),
  );
  const pairs = useQuery(() =>
    modelsQuery({
      since: props.since,
      until: props.until,
      project: props.project,
      author: props.author,
      by: "model_purpose",
    }),
  );
  return (
    <CardSection fallback={<Skeleton class="mx-5 mb-5 h-24 rounded-lg" />}>
      <ModelCostView by={props.by} rows={top.data} pairs={pairs.data} />
    </CardSection>
  );
}

/** {@link ModelCostTable} over rows already read, such as one Run's. */
export function ModelCostView(props: {
  by: ModelGrouping;
  rows: ModelRow[];
  pairs: ModelRow[];
  /** One line instead of the range's empty state, for one record's calls. */
  empty?: string;
  /** The rows are one Run's: no Runs column, which would read 1 throughout. */
  oneRun?: boolean;
}) {
  const other = (): ModelGrouping =>
    props.by === "model" ? "purpose" : "model";
  const spend = () => props.rows.reduce((sum, row) => sum + row.cost_usd, 0);
  const share = (row: ModelRow) =>
    unpriced(row) || spend() === 0 ? undefined : row.cost_usd / spend();
  const children = (row: ModelRow) =>
    props.pairs.filter(
      (pair) => keyOf(pair, props.by) === keyOf(row, props.by),
    );
  const name = (row: ModelRow, by: ModelGrouping) =>
    by === "model" ? (row.model ?? "") : purposeLabel(row.purpose ?? "");
  const [open, setOpen] = createSignal<string[]>([]);
  const toggle = (key: string) =>
    setOpen((keys) =>
      keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key],
    );
  const byLabel = (by: ModelGrouping) =>
    by === "model" ? m.col_model() : m.col_purpose();

  return (
    <Show
      when={props.rows.length > 0}
      fallback={
        <Show
          when={props.empty}
          fallback={<EmptyState title={m.models_none()} />}
        >
          {(text) => <EmptyLine>{text()}</EmptyLine>}
        </Show>
      }
    >
      <div class="scrollbar-thin overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="border-y border-line bg-raised/40 text-xs text-ink-3">
            <tr>
              <th scope="col" class="py-2.5 pr-3 pl-5 text-left font-medium">
                {byLabel(props.by)}
              </th>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-sm:hidden"
              >
                {m.col_calls()}
              </th>
              <Show when={!props.oneRun}>
                <th
                  scope="col"
                  class="px-3 py-2.5 text-right font-medium max-sm:hidden"
                >
                  {m.col_runs()}
                </th>
              </Show>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-md:hidden"
              >
                {m.col_tokens()}
              </th>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-lg:hidden"
              >
                {m.col_cache_hit()}
              </th>
              <th
                scope="col"
                class="px-3 py-2.5 text-right font-medium max-lg:hidden"
              >
                {m.col_share()}
              </th>
              <th scope="col" class="py-2.5 pr-5 pl-3 text-right font-medium">
                {m.col_cost()}
              </th>
            </tr>
          </thead>
          <For each={props.rows} keyed={(row) => keyOf(row, props.by)}>
            {(row) => {
              const key = () => keyOf(row(), props.by);
              const expanded = () => open().includes(key());
              return (
                <tbody class="border-b border-line tabular last:border-b-0">
                  <tr class="transition-colors hover:bg-raised/50">
                    <td class="w-full max-w-0 min-w-32 py-2.5 pr-3 pl-3">
                      <button
                        type="button"
                        class="flex max-w-full items-center gap-1.5 rounded-md px-2 py-0.5 text-left hover:text-accent-ink"
                        aria-expanded={expanded() ? "true" : "false"}
                        aria-label={m.models_expand({
                          name: name(row(), props.by),
                          by: byLabel(other()).toLowerCase(),
                        })}
                        onClick={() => toggle(key())}
                      >
                        <Icon
                          icon={ChevronRight}
                          class={cn(
                            "size-3.5 shrink-0 text-ink-3 transition-transform",
                            expanded() && "rotate-90",
                          )}
                        />
                        <span
                          class={cn(
                            "truncate",
                            props.by === "model" && "font-mono text-[13px]",
                          )}
                        >
                          {name(row(), props.by)}
                        </span>
                      </button>
                      <Show when={row().fallbackCalls > 0}>
                        <Badge tone="warning" class="mt-1 ml-7 sm:hidden">
                          {m.models_fallback({ count: row().fallbackCalls })}
                        </Badge>
                      </Show>
                    </td>
                    <CallsCell row={row()} />
                    <Show when={!props.oneRun}>
                      <td class="px-3 py-2.5 text-right text-ink-2 max-sm:hidden">
                        {count(row().runs)}
                      </td>
                    </Show>
                    <td class="px-3 py-2.5 text-right text-ink-2 max-md:hidden">
                      <TokenTotal row={row()} />
                    </td>
                    <CacheHitCell row={row()} />
                    <td class="px-3 py-2.5 text-right max-lg:hidden">
                      <ShareBar share={share(row())} />
                    </td>
                    <td class="py-2.5 pr-5 pl-3 text-right font-medium whitespace-nowrap">
                      <span class={cn(unpriced(row()) && "text-ink-3")}>
                        {cost(row().cost_usd, row().cost_is_lower_bound)}
                      </span>
                    </td>
                  </tr>
                  <Show when={expanded()}>
                    <For
                      each={children(row())}
                      keyed={(pair) => keyOf(pair, other())}
                    >
                      {(pair) => (
                        <tr class="bg-raised/30 text-ink-2">
                          <td
                            class={cn(
                              "w-full max-w-0 min-w-32 truncate py-2 pr-3 pl-12",
                              other() === "model" && "font-mono text-[13px]",
                            )}
                          >
                            {name(pair(), other())}
                          </td>
                          <CallsCell row={pair()} />
                          <Show when={!props.oneRun}>
                            <td class="px-3 py-2 text-right max-sm:hidden">
                              {count(pair().runs)}
                            </td>
                          </Show>
                          <td class="px-3 py-2 text-right max-md:hidden">
                            <TokenTotal row={pair()} />
                          </td>
                          <CacheHitCell row={pair()} />
                          <td class="px-3 py-2 text-right max-lg:hidden">
                            <ShareBar share={share(pair())} />
                          </td>
                          <td class="py-2 pr-5 pl-3 text-right whitespace-nowrap">
                            {cost(pair().cost_usd, pair().cost_is_lower_bound)}
                          </td>
                        </tr>
                      )}
                    </For>
                  </Show>
                </tbody>
              );
            }}
          </For>
        </table>
      </div>
      <Show when={!props.oneRun}>
        <p class="border-t border-line px-5 py-3 text-xs text-ink-3">
          {m.models_caveat()}
        </p>
      </Show>
    </Show>
  );
}

function CacheHitCell(props: { row: ModelRow }) {
  const hit = () => cacheReadShare(props.row);
  return (
    <td class="px-3 py-2.5 text-right text-ink-2 whitespace-nowrap max-lg:hidden">
      {hit() === undefined ? "–" : percent(hit() as number)}
    </td>
  );
}

function CallsCell(props: { row: ModelRow }) {
  return (
    <td class="px-3 py-2.5 text-right max-sm:hidden">
      {/* The badge under the number it qualifies keeps the numbers aligned. */}
      {count(props.row.calls)}
      <Show when={props.row.fallbackCalls > 0}>
        <Badge tone="warning" class="mt-1 ml-auto flex w-fit">
          {m.models_fallback({ count: props.row.fallbackCalls })}
        </Badge>
      </Show>
    </td>
  );
}

export function ShareBar(props: {
  share: number | undefined;
  trackClass?: string;
  valueClass?: string;
  minWidth?: boolean;
}) {
  const width = () => {
    const pct = (props.share ?? 0) * 100;
    return `${props.minWidth === false ? pct : Math.max(1, pct)}%`;
  };
  return (
    <Show
      when={props.share !== undefined}
      fallback={<span class="text-ink-3">{m.placeholder()}</span>}
    >
      <div class="flex items-center justify-end gap-3">
        <div
          class={cn("h-1.5 w-20 rounded-full bg-raised", props.trackClass)}
          aria-hidden="true"
        >
          <div
            class="h-full rounded-full bg-series-1"
            style={{ width: width() }}
          />
        </div>
        <span class={cn("w-10 text-right", props.valueClass)}>
          {percent(props.share ?? 0)}
        </span>
      </div>
    </Show>
  );
}

/** {@link ModelCostTable} by model in a card, for one Project or all of them. */
export function ModelBreakdown(props: UsageWindow & { scope: string }) {
  return (
    <Card>
      <CardHeader
        title={m.models_title()}
        subtitle={m.models_subtitle({ scope: props.scope })}
      />
      <ModelCostTable
        since={props.since}
        until={props.until}
        project={props.project}
        author={props.author}
        by="model"
      />
    </Card>
  );
}
