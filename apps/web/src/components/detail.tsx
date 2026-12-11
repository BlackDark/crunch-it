import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { ErrorState, isNotFound, NotFoundCard } from "./states.tsx";
import { Card } from "./ui/card.tsx";

/** A detail page's error: a 404 reads the same whether hidden or missing. */
export function DetailError(props: { error: unknown; retry: () => void }) {
  return (
    <Show
      when={isNotFound(props.error)}
      fallback={<ErrorState error={props.error} retry={props.retry} />}
    >
      <NotFoundCard />
    </Show>
  );
}

/** Label and value pairs that wrap into as many columns as fit. */
export function Facts(props: {
  items: { label: string; value: JSX.Element; note?: string }[];
}) {
  return (
    <Card class="overflow-hidden">
      {/* Cells draw their top and left borders; the card clips the outer ones. */}
      <dl class="-mt-px -ml-px flex flex-wrap">
        <For each={props.items} keyed={(item) => item.label}>
          {(item) => (
            <div class="min-w-0 flex-[1_1_10rem] border-t border-l border-line px-4 py-3 sm:px-5">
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
