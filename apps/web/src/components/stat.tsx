import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

/** One headline number with its label and a quiet note underneath. */
export function Stat(props: {
  label: string;
  value: string;
  note?: string;
  accent?: boolean;
  children?: JSX.Element;
}) {
  return (
    <div class="flex min-w-0 flex-col rounded-card bg-surface px-4 py-3 shadow-card sm:px-5 sm:py-4 ring-1 ring-line">
      <span class="truncate text-xs font-medium text-ink-2 sm:text-[13px]">
        {props.label}
      </span>
      <span
        class={[
          "mt-1 truncate text-2xl leading-8 sm:mt-1.5 sm:text-[28px] sm:leading-9 font-semibold tracking-tight",
          props.accent ? "text-accent-ink" : "text-ink",
        ]}
      >
        {props.value}
      </span>
      <Show when={props.note}>
        <span class="mt-1 truncate text-xs text-ink-3">{props.note}</span>
      </Show>
      {props.children}
    </div>
  );
}
