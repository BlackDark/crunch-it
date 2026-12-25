import { For } from "solid-js";
import { count, duration } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";

/**
 * The whole queue in three figures, hidden Projects included, as the metrics
 * count it: side by side in a row, or one under another filling a column.
 */
export function QueueFigures(props: {
  summary: { running: number; waiting: number; oldestWaitMs: number | null };
  layout: "row" | "column";
}) {
  const figures = () => [
    { label: m.queue_running(), value: count(props.summary.running) },
    { label: m.queue_waiting(), value: count(props.summary.waiting) },
    {
      label: m.queue_oldest(),
      value:
        props.summary.oldestWaitMs === null
          ? m.placeholder()
          : duration(props.summary.oldestWaitMs),
    },
  ];
  return (
    <dl
      class={[
        "border-t border-line",
        props.layout === "row"
          ? "grid grid-cols-3 divide-x divide-line"
          : "flex flex-1 flex-col divide-y divide-line",
      ]}
    >
      <For each={figures()} keyed={(figure) => figure.label}>
        {(figure) => (
          <div
            class={[
              "min-w-0 py-3",
              // On phones a row's inner cells narrow; its edges keep the card's padding.
              props.layout === "row"
                ? "px-3 first:pl-5 last:pr-5 sm:px-5"
                : "flex flex-1 items-center justify-between gap-3 px-5",
            ]}
          >
            <dt class="truncate text-xs font-medium text-ink-2">
              {figure().label}
            </dt>
            <dd
              class={[
                "truncate font-semibold tracking-tight max-sm:whitespace-normal tabular text-ink",
                props.layout === "row"
                  ? "mt-1 text-base sm:text-xl"
                  : "text-lg",
              ]}
            >
              {figure().value}
            </dd>
          </div>
        )}
      </For>
    </dl>
  );
}
