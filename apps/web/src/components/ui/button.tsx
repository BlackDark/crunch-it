import type { JSX } from "@solidjs/web";
import { cva, type VariantProps } from "class-variance-authority";
import { omit } from "solid-js";
import { cn } from "../../lib/cn.ts";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-[background-color,color,box-shadow,opacity] duration-150 disabled:pointer-events-none disabled:opacity-50 select-none",
  {
    variants: {
      variant: {
        primary:
          "bg-accent-fill text-white shadow-sm hover:bg-accent-fill-hover active:bg-accent-fill-hover",
        secondary:
          "bg-raised text-ink ring-1 ring-line-strong ring-inset hover:bg-line-strong/40",
        ghost: "text-ink-2 hover:bg-raised hover:text-ink",
        danger:
          "bg-raised text-critical-ink ring-1 ring-line-strong ring-inset hover:bg-critical/10",
      },
      size: {
        sm: "h-8 px-3",
        md: "h-9 px-3.5",
        lg: "h-11 px-5 text-[15px]",
        icon: "size-9",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants>;

export function Button(props: ButtonProps) {
  const rest = omit(props, "class", "variant", "size", "type");
  return (
    <button
      type={props.type ?? "button"}
      class={cn(
        buttonVariants({ variant: props.variant, size: props.size }),
        props.class,
      )}
      {...rest}
    />
  );
}
