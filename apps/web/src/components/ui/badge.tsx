import { cva, type VariantProps } from "class-variance-authority";
import type { ParentProps } from "solid-js";
import { cn } from "../../lib/cn.ts";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap ring-1 ring-inset",
  {
    variants: {
      tone: {
        neutral: "bg-raised text-ink-2 ring-line",
        accent: "bg-accent-soft text-accent-ink ring-accent/20",
        good: "bg-good/10 text-good-ink ring-good/25",
        warning: "bg-warning/12 text-warning-ink ring-warning/30",
        critical: "bg-critical/10 text-critical-ink ring-critical/25",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export function Badge(
  props: ParentProps<VariantProps<typeof badgeVariants> & { class?: string }>,
) {
  return (
    <span class={cn(badgeVariants({ tone: props.tone }), props.class)}>
      {props.children}
    </span>
  );
}
