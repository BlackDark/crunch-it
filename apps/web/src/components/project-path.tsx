import { Link } from "@tanstack/solid-router";
import { createMemo, Show } from "solid-js";
import { cn } from "../lib/cn.ts";

/**
 * A Project or group path that stays readable when space runs out: the top
 * namespace and the name stay whole, the segments between shrink to "…".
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
      <Show when={parts().top !== undefined}>
        <span class="shrink-0">{parts().top}/</span>
      </Show>
      <Show when={parts().middle}>
        <span class="min-w-[1.5ch] truncate">{parts().middle}</span>
        <span class="shrink-0">/</span>
      </Show>
      <span class="max-w-full shrink-0 truncate">{parts().name}</span>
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
