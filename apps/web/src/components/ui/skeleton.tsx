import { cn } from "../../lib/cn.ts";

export function Skeleton(props: { class?: string }) {
  return (
    <div
      aria-hidden="true"
      class={cn("animate-pulse rounded-md bg-raised", props.class)}
    />
  );
}
