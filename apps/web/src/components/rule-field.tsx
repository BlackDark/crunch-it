import { onSettled, Show } from "solid-js";
import { cn } from "../lib/cn.ts";
import { m } from "../paraglide/messages.js";

/** As long as a rule may be; the server checks the same. */
const maxRuleLength = 500;
/** How much room is left when the field starts counting it down. */
const nearLimit = 50;

/** The text of a Learning, with how much room is left. */
export function RuleField(props: {
  value: string;
  onInput: (value: string) => void;
  onSubmit?: () => void;
  autofocus?: boolean;
  /** Show the "Rule" label, where nothing else names the field. */
  labelled?: boolean;
}) {
  let field: HTMLTextAreaElement | undefined;
  // The browser honours `autofocus` only once per page load.
  onSettled(() => {
    if (props.autofocus) field?.focus();
  });
  const left = () => maxRuleLength - props.value.trim().length;
  return (
    <label class="block">
      <span
        class={
          props.labelled
            ? "mb-1.5 block text-xs font-medium text-ink-2"
            : "sr-only"
        }
      >
        {m.learning_rule()}
      </span>
      <textarea
        ref={(el) => (field = el)}
        value={props.value}
        rows={4}
        maxlength={maxRuleLength + 50}
        placeholder={m.learning_rule_placeholder()}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            props.onSubmit?.();
          }
        }}
        class="block w-full resize-y rounded-lg bg-raised px-3 py-2.5 text-[15px] leading-6 text-ink ring-1 ring-line outline-hidden ring-inset placeholder:text-hint focus-visible:ring-2 focus-visible:ring-accent"
      />
      <Show when={left() <= nearLimit}>
        <span
          class={cn(
            "mt-1.5 block text-right text-xs tabular",
            left() < 0 ? "text-critical-ink" : "text-ink-3",
          )}
        >
          {m.learning_rule_left({ count: left() })}
        </span>
      </Show>
    </label>
  );
}

/** Whether a rule can be sent as it stands. */
export const ruleReady = (value: string) =>
  value.trim().length > 0 && value.trim().length <= maxRuleLength;
