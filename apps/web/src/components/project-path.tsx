import { Link } from "@tanstack/solid-router";
import { createMemo, Show } from "solid-js";
import { cn } from "../lib/cn.ts";

/**
 * A Project or group path that stays readable when space runs out: the
 * segments between the top namespace and the name shrink first, down to "…",
 * then a long top namespace, and only then the name. Screen readers get the
 * whole path.
 */
export function ProjectPath(props: { path: string; class?: string }) {
  const parts = createMemo(() => {
    const segments = props.path.split("/");
    const name = segments.pop() ?? "";
    const top = segments.shift();
    return { top, middle: segments.join("/"), name };
  });
  return (
    <span
      class={cn("flex min-w-0 overflow-hidden font-mono", props.class)}
      title={props.path}
    >
      <span class="sr-only">{props.path}</span>
      <Show when={parts().top !== undefined}>
        <span
          class={
            (parts().top?.length ?? 0) > 12
              ? "min-w-[12ch] shrink-[99] truncate"
              : "shrink-0"
          }
          aria-hidden="true"
        >
          {parts().top}
        </span>
        <span class="shrink-0" aria-hidden="true">
          /
        </span>
      </Show>
      <Show when={parts().middle}>
        <span class="min-w-[1ch] shrink-[99999] truncate" aria-hidden="true">
          {parts().middle}
        </span>
        <span class="shrink-0" aria-hidden="true">
          /
        </span>
      </Show>
      <span class="min-w-0 truncate" aria-hidden="true">
        {parts().name}
      </span>
    </span>
  );
}

/** A Project's path linking to its page. */
export function ProjectLink(props: {
  id: number;
  path: string;
  class?: string;
}) {
  return (
    <Link
      to="/projects/$id"
      params={{ id: String(props.id) }}
      class={cn("min-w-0 rounded-sm hover:text-accent-ink", props.class)}
    >
      <ProjectPath path={props.path} class="text-[0.93em]" />
    </Link>
  );
}
