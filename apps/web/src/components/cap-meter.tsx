import { CircleAlert, TriangleAlert } from "lucide";
import { For, Show } from "solid-js";
import type { Overview } from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import { compact, percent, usd } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { ProjectPath } from "./project-path.tsx";
import { Badge } from "./ui/badge.tsx";

type CapStatus = Overview["caps"][number];

type Meter = {
  period: "day" | "month";
  spent: number;
  cap: number;
  tokens: boolean;
};

/** Each cap of one Project or group with what it spent against it. */
export function metersOf(status: CapStatus): Meter[] {
  const { caps, spent } = status;
  const meters: Meter[] = [];
  if (caps.dailyCostUsd !== undefined)
    meters.push({
      period: "day",
      spent: spent.dayCost,
      cap: caps.dailyCostUsd,
      tokens: false,
    });
  if (caps.monthlyCostUsd !== undefined)
    meters.push({
      period: "month",
      spent: spent.monthCost,
      cap: caps.monthlyCostUsd,
      tokens: false,
    });
  // Token caps count unpriced models only; most hosts never touch them, so
  // they show once used, or when a scope has no cost cap to show instead.
  const quiet = meters.length > 0;
  if (caps.dailyTokens !== undefined && (spent.dayTokens > 0 || !quiet))
    meters.push({
      period: "day",
      spent: spent.dayTokens,
      cap: caps.dailyTokens,
      tokens: true,
    });
  if (caps.monthlyTokens !== undefined && (spent.monthTokens > 0 || !quiet))
    meters.push({
      period: "month",
      spent: spent.monthTokens,
      cap: caps.monthlyTokens,
      tokens: true,
    });
  return meters;
}

export const ratioOf = (meter: Meter) =>
  meter.cap > 0 ? meter.spent / meter.cap : 0;

/** From this share on a cap counts as nearly reached. */
export const nearRatio = 0.8;

const level = (ratio: number) =>
  ratio >= 1 ? "critical" : ratio >= nearRatio ? "warning" : "normal";

/** How full a Project's or group's fullest cap is, for ordering. */
export const fullestRatio = (status: CapStatus) =>
  Math.max(0, ...metersOf(status).map(ratioOf));

/** Whether any of a Project's or group's caps is reached. */
export const isReached = (status: CapStatus) =>
  metersOf(status).some((meter) => ratioOf(meter) >= 1);

/**
 * One cap as a bar. Past the cap the track grows to the spend, a tick marks
 * the cap, and the overspend shows in a deeper red.
 */
function MeterBar(props: { meter: Meter; name: string }) {
  const ratio = () => ratioOf(props.meter);
  const scale = () => Math.max(1, ratio());
  const within = () => (Math.min(1, ratio()) / scale()) * 100;
  const over = () => ((ratio() - Math.min(1, ratio())) / scale()) * 100;
  const label = () =>
    props.meter.period === "day" ? m.caps_today() : m.caps_month();
  const amount = () =>
    props.meter.tokens
      ? m.caps_tokens_of({
          spent: compact(props.meter.spent),
          cap: compact(props.meter.cap),
        })
      : m.caps_of({
          spent: usd(props.meter.spent),
          cap: usd(props.meter.cap),
        });
  return (
    <div>
      <div class="flex items-baseline justify-between gap-3 text-xs">
        <span class="text-ink-2">{label()}</span>
        <span class="text-right tabular text-ink-2">
          <span class="font-medium text-ink">{amount()}</span>
          <span
            class={cn(
              "ml-2 inline-block w-10 text-right",
              level(ratio()) === "critical" && "font-medium text-critical-ink",
              level(ratio()) === "warning" && "font-medium text-warning-ink",
            )}
          >
            {percent(ratio())}
          </span>
        </span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: <meter> cannot draw the tick and overspend segment */}
      <div
        class="relative mt-1.5 flex h-1.5 rounded-full bg-raised"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={props.meter.cap}
        aria-valuenow={Math.min(props.meter.spent, props.meter.cap)}
        aria-valuetext={amount()}
        aria-label={`${props.name} ${label()}`}
      >
        <div
          class={cn(
            "h-full rounded-l-full transition-[width] duration-500",
            over() === 0 && "rounded-r-full",
            // Past the cap the budget part turns neutral and the overspend carries the red.
            over() > 0 && "bg-ink-3/60",
            over() === 0 && level(ratio()) === "normal" && "bg-accent",
            over() === 0 && level(ratio()) === "warning" && "bg-warning",
            over() === 0 && level(ratio()) === "critical" && "bg-critical",
          )}
          style={{ width: `${Math.max(ratio() > 0 ? 1.5 : 0, within())}%` }}
        />
        <Show when={over() > 0}>
          <div
            class="h-full rounded-r-full bg-critical transition-[width] duration-500"
            style={{ width: `${over()}%` }}
          />
          <span
            class="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-ink"
            style={{ left: `calc(${within()}% - 1px)` }}
            aria-hidden="true"
          />
        </Show>
      </div>
    </div>
  );
}

/** A Project's or group's caps, with what reaching one means. */
export function CapMeters(props: { status: CapStatus }) {
  const meters = () => metersOf(props.status);
  const reached = () => meters().filter((meter) => ratioOf(meter) >= 1);
  const near = () =>
    !reached().length &&
    meters().some((meter) => level(ratioOf(meter)) === "warning");
  return (
    <div class="py-3">
      <div class="flex items-center gap-2">
        <Show when={props.status.scope === "group"}>
          <Badge>{m.scope_group()}</Badge>
        </Show>
        <ProjectPath
          path={props.status.name}
          class="min-w-0 flex-1 text-[13px] text-ink"
        />
        <Show when={near()}>
          <Badge tone="warning">
            <Icon icon={TriangleAlert} class="size-3" />
            {m.caps_near()}
          </Badge>
        </Show>
      </div>
      <div class="mt-2.5 grid gap-2.5">
        <For
          each={meters()}
          keyed={(meter) => `${meter.period}:${meter.tokens}`}
        >
          {(meter) => <MeterBar meter={meter()} name={props.status.name} />}
        </For>
      </div>
      <Show when={reached().length > 0}>
        <p class="mt-2.5 flex items-start gap-1.5 text-xs text-critical-ink">
          <Icon icon={CircleAlert} class="mt-px size-3.5 shrink-0" />
          {reached().some((meter) => meter.period === "month")
            ? m.caps_paused_month()
            : m.caps_paused_day()}
        </p>
      </Show>
    </div>
  );
}
