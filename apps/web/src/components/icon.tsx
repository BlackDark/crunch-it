import type { IconNode } from "lucide";
import { For } from "solid-js";
import { cn } from "../lib/cn.ts";

/**
 * A Lucide icon from its node list: lucide-solid targets Solid 1, so the
 * framework-free `lucide` package supplies the shapes.
 */
export function Icon(props: {
  icon: IconNode;
  class?: string;
  label?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={cn("size-4 shrink-0", props.class)}
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    >
      <For each={props.icon}>
        {(node) => {
          const [tag, attrs] = node as [string, Record<string, string>];
          return tag === "path" ? (
            <path {...attrs} />
          ) : tag === "circle" ? (
            <circle {...attrs} />
          ) : tag === "rect" ? (
            <rect {...attrs} />
          ) : tag === "line" ? (
            <line {...attrs} />
          ) : tag === "polyline" ? (
            <polyline {...attrs} />
          ) : tag === "polygon" ? (
            <polygon {...attrs} />
          ) : tag === "ellipse" ? (
            <ellipse {...attrs} />
          ) : null;
        }}
      </For>
    </svg>
  );
}
