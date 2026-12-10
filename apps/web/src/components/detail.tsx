import type { JSX } from "@solidjs/web";
import { SearchX } from "lucide";
import { For, Show } from "solid-js";
import { ApiError } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { EmptyState, ErrorState } from "./states.tsx";
import { Card } from "./ui/card.tsx";

/** A detail page's error: a 404 reads the same whether hidden or missing. */
export function DetailError(props: { error: unknown; retry: () => void }) {
  return (
    <Show
      when={
        props.error instanceof ApiError && props.error.message === "not found"
      }
      fallback={<ErrorState error={props.error} retry={props.retry} />}
    >
      <Card>
        <EmptyState
          icon={SearchX}
          title={m.not_found_title()}
          body={m.not_found_body()}
        />
      </Card>
    </Show>
  );
}

/** Label and value pairs in a responsive grid. */
export function Facts(props: {
  items: { label: string; value: JSX.Element; note?: string }[];
}) {
  return (
    <Card class="overflow-hidden">
      <dl class="grid grid-cols-2 gap-px bg-line sm:grid-cols-3 lg:grid-cols-4">
        <For each={props.items} keyed={(item) => item.label}>
          {(item) => (
            <div class="bg-surface px-4 py-3 sm:px-5">
              <dt class="text-xs font-medium text-ink-2">{item().label}</dt>
              <dd class="mt-1 text-sm font-medium tabular text-ink">
                {item().value}
              </dd>
              <Show when={item().note}>
                <p class="mt-0.5 text-xs text-ink-3">{item().note}</p>
              </Show>
            </div>
          )}
        </For>
      </dl>
    </Card>
  );
}
