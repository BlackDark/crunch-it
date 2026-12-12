import { type ParentProps, Show } from "solid-js";
import { cn } from "../lib/cn.ts";
import { Skeleton } from "./ui/skeleton.tsx";

/** One headline number with its label and a quiet note underneath. */
export function Stat(props: {
  label: string;
  value: string;
  note?: string;
  class?: string;
}) {
  return (
    <div
      class={cn(
        "flex h-full min-w-0 flex-col rounded-card bg-surface px-4 py-3 shadow-card ring-1 ring-line sm:px-5 sm:py-4",
        props.class,
      )}
    >
      <span class="truncate text-xs font-medium text-ink-2 sm:text-[13px]">
        {props.label}
      </span>
      <span class="mt-1 truncate text-2xl leading-8 font-semibold tracking-tight tabular text-ink sm:mt-1.5 sm:text-[28px] sm:leading-9">
        {props.value}
      </span>
      <Show when={props.note}>
        <span class="mt-1 truncate text-xs text-ink-3">{props.note}</span>
      </Show>
    </div>
  );
}

/** A row of {@link Stat} tiles: two per row on phones, four from 1024px. */
export function Stats(props: ParentProps<{ class?: string }>) {
  return (
    <div
      class={cn("grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4", props.class)}
    >
      {props.children}
    </div>
  );
}

/** Four placeholder tiles matching {@link Stats}. */
export function StatsSkeleton() {
  return (
    <Stats>
      <Skeleton class="h-[104px] rounded-card" />
      <Skeleton class="h-[104px] rounded-card" />
      <Skeleton class="h-[104px] rounded-card" />
      <Skeleton class="h-[104px] rounded-card" />
    </Stats>
  );
}
