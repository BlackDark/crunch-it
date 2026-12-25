import { Show } from "solid-js";
import { cn } from "../lib/cn.ts";
import { m } from "../paraglide/messages.js";

/** "!12" in mono, then the title, or an italic "Untitled" without one. */
export function ChangeRequestTitle(props: {
  iid: number;
  title: string | null;
  class?: string;
  /** Classes of the "!12" part, such as its colour. */
  iidClass?: string;
}) {
  return (
    <span class={cn("flex min-w-0 items-baseline gap-2", props.class)}>
      <span class={cn("shrink-0 font-mono text-[0.9em]", props.iidClass)}>
        !{props.iid}
      </span>
      <Show
        when={props.title}
        fallback={
          <span class="truncate pr-0.5 italic text-ink-3">{m.untitled()}</span>
        }
      >
        <span class="truncate">{props.title}</span>
      </Show>
    </span>
  );
}
