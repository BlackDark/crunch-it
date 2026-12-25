import { ToggleGroup } from "@kobalte/core/toggle-group";
import { For } from "solid-js";
import { cn } from "../../lib/cn.ts";

/** One choice among a few, as a row of toggles. */
export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  class?: string;
}) {
  return (
    <ToggleGroup
      aria-label={props.label}
      value={props.value}
      onChange={(value) => {
        // A click on the selected item clears it; keep one selected.
        if (value) props.onChange(value as T);
      }}
      class={cn(
        "inline-flex h-9 items-center gap-0.5 rounded-lg bg-raised p-0.5 ring-1 ring-line ring-inset",
        props.class,
      )}
    >
      <For each={props.options} keyed={(option) => option.value}>
        {(option) => (
          <ToggleGroup.Item
            value={option().value}
            class="h-8 min-w-0 rounded-md px-3 max-sm:px-1.5 text-[13px] whitespace-nowrap font-medium text-ink-2 transition-colors hover:text-ink data-[pressed]:bg-accent-soft data-[pressed]:text-accent-ink data-[pressed]:ring-1 data-[pressed]:ring-accent data-[pressed]:ring-inset"
          >
            {option().label}
          </ToggleGroup.Item>
        )}
      </For>
    </ToggleGroup>
  );
}
