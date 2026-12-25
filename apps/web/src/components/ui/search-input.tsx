import { Search, X } from "lucide";
import { Show } from "solid-js";
import { cn } from "../../lib/cn.ts";
import { m } from "../../paraglide/messages.js";
import { Icon } from "../icon.tsx";

/** A search box with a button that clears it. */
export function SearchInput(props: {
  label: string;
  value: string;
  onInput: (value: string) => void;
  /** For a search the server runs, which refuses longer ones. */
  maxLength?: number;
  class?: string;
}) {
  let input: HTMLInputElement | undefined;
  return (
    <div class={cn("relative", props.class)}>
      <label>
        <span class="sr-only">{props.label}</span>
        <Icon
          icon={Search}
          class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3"
        />
        <input
          ref={(el) => (input = el)}
          type="search"
          value={props.value}
          onInput={(e) => props.onInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && props.value) {
              e.preventDefault();
              props.onInput("");
            }
          }}
          maxlength={props.maxLength}
          placeholder={props.label}
          class="h-9 w-full rounded-lg bg-raised pr-9 pl-9 text-sm ring-1 ring-line outline-hidden ring-inset placeholder:text-hint focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-search-cancel-button]:hidden"
        />
      </label>
      <Show when={props.value}>
        <button
          type="button"
          aria-label={m.search_clear()}
          class="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-ink-3 hover:bg-line-strong/40 hover:text-ink"
          onClick={() => {
            props.onInput("");
            input?.focus();
          }}
        >
          <Icon icon={X} class="size-3.5" />
        </button>
      </Show>
    </div>
  );
}
