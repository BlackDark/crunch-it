import type { JSX } from "@solidjs/web";
import { cva, type VariantProps } from "class-variance-authority";
import { omit } from "solid-js";
import { cn } from "../../lib/cn.ts";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-[background-color,color,box-shadow,opacity] duration-150 disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50 select-none",
  {
    variants: {
      variant: {
        primary:
          "bg-accent-fill text-white shadow-sm hover:bg-accent-fill-hover active:bg-accent-fill-hover",
        secondary:
          "bg-raised text-ink ring-1 ring-line-strong ring-inset hover:bg-line-strong/40",
        danger:
          "bg-raised text-critical-ink ring-1 ring-line-strong ring-inset hover:bg-critical/10",
      },
      size: {
        sm: "h-8 px-3",
        md: "h-9 px-3.5",
        lg: "h-11 px-5 text-[15px]",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

type ButtonProps = Omit<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  "onClick"
> &
  VariantProps<typeof buttonVariants> & {
    onClick?: (
      event: MouseEvent & { currentTarget: HTMLButtonElement },
    ) => void;
    /**
     * Does nothing for now, but keeps the focus, which `disabled` drops:
     * for a button that turns off right after its own click.
     */
    inactive?: boolean;
  };

export function Button(props: ButtonProps) {
  const rest = omit(
    props,
    "class",
    "variant",
    "size",
    "type",
    "inactive",
    "onClick",
  );
  return (
    <button
      type={props.type ?? "button"}
      class={cn(
        buttonVariants({ variant: props.variant, size: props.size }),
        props.class,
      )}
      // Kobalte's dialogs keep the focus inside by tabindex, not by `disabled`.
      tabindex={props.disabled ? -1 : undefined}
      aria-disabled={props.inactive ? "true" : undefined}
      onClick={(event) => {
        if (props.inactive) event.preventDefault();
        else props.onClick?.(event);
      }}
      {...rest}
    />
  );
}
