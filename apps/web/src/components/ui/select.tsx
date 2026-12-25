import { Select as KSelect } from "@kobalte/core/select";
import { Check, ChevronsUpDown } from "lucide";
import { Show } from "solid-js";
import { cn } from "../../lib/cn.ts";
import { Icon } from "../icon.tsx";

type Option = { value: string; label: string; mono?: boolean };

/** A themed single choice from a list, with keyboard type-ahead. */
export function Select(props: {
  label: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  class?: string;
  /** Keep the list in place, for a select inside a dialog, which hides the rest of the page. */
  inline?: boolean;
  /** Shown until a value is picked; without it the first option stands in. */
  placeholder?: string;
  disabled?: boolean;
}) {
  const content = () => (
    <KSelect.Content class="z-50 max-h-80 min-w-56 overflow-hidden rounded-xl bg-surface p-1 shadow-xl ring-1 ring-line-strong">
      <KSelect.Listbox class="scrollbar-thin max-h-72 overflow-y-auto outline-hidden" />
    </KSelect.Content>
  );
  const selected = () =>
    props.options.find((option) => option.value === props.value) ??
    (props.placeholder === undefined ? props.options[0] : undefined);
  return (
    <KSelect<Option>
      options={props.options}
      optionValue="value"
      optionTextValue="label"
      value={selected() ?? null}
      placeholder={<span class="text-hint">{props.placeholder}</span>}
      // Kobalte reselects the current option whenever the options change.
      onChange={(option) =>
        option && option.value !== props.value && props.onChange(option.value)
      }
      gutter={6}
      sameWidth={false}
      placement="bottom-end"
      disabled={props.disabled}
      itemComponent={(item) => (
        <KSelect.Item
          item={item.item}
          class="flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-ink focus-inset data-[highlighted]:bg-raised"
        >
          <KSelect.ItemLabel
            class={cn(
              "flex-1 truncate",
              item.item.rawValue.mono && "font-mono text-[13px]",
            )}
          >
            {item.item.rawValue.label}
          </KSelect.ItemLabel>
          <KSelect.ItemIndicator>
            <Icon icon={Check} class="size-3.5 text-accent-ink" />
          </KSelect.ItemIndicator>
        </KSelect.Item>
      )}
    >
      <KSelect.Trigger
        aria-label={props.label}
        class={cn(
          "flex h-9 min-w-0 items-center gap-2 rounded-lg bg-raised px-3 text-sm ring-1 ring-line outline-hidden ring-inset hover:text-ink focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:text-inherit",
          props.class,
        )}
      >
        <KSelect.Value<Option>
          class={cn("truncate", selected()?.mono && "font-mono text-[13px]")}
        >
          {(state) => state.selectedOption()?.label}
        </KSelect.Value>
        <Icon
          icon={ChevronsUpDown}
          class="ml-auto size-3.5 shrink-0 text-ink-3"
        />
      </KSelect.Trigger>
      <Show when={!props.inline} fallback={content()}>
        <KSelect.Portal>{content()}</KSelect.Portal>
      </Show>
    </KSelect>
  );
}
