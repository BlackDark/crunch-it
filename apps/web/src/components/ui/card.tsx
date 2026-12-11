import type { JSX } from "@solidjs/web";
import type { ParentProps } from "solid-js";
import { Show } from "solid-js";
import { cn } from "../../lib/cn.ts";

export function Card(props: ParentProps<{ class?: string; id?: string }>) {
  return (
    <section
      id={props.id}
      class={cn(
        "rounded-card bg-surface shadow-card ring-1 ring-line",
        props.class,
      )}
    >
      {props.children}
    </section>
  );
}

export function CardHeader(props: {
  title: string;
  subtitle?: string;
  actions?: JSX.Element;
  class?: string;
}) {
  return (
    <header
      class={cn(
        "flex items-start justify-between gap-4 px-5 pt-4 pb-3",
        props.class,
      )}
    >
      <div class="min-w-0">
        <h2 class="text-[15px] font-semibold tracking-tight text-ink">
          {props.title}
        </h2>
        <Show when={props.subtitle}>
          <p class="mt-0.5 text-[13px] text-ink-2">{props.subtitle}</p>
        </Show>
      </div>
      <Show when={props.actions}>
        <div class="flex shrink-0 items-center gap-2">{props.actions}</div>
      </Show>
    </header>
  );
}
