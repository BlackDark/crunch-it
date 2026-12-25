import { Tooltip } from "@kobalte/core/tooltip";
import { For, Show } from "solid-js";
import { cacheReadShare, tokensOf } from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import { compact, count, percent } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";
import { tooltipClass } from "./ui/tooltip.ts";

type TokenParts = {
  tokens_input: number;
  tokens_output: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
};

/** A row's token total; hover or focus shows its input, output, cache read and cache write. */
export function TokenTotal(props: { row: TokenParts }) {
  const share = () => cacheReadShare(props.row);
  const parts = () =>
    [
      [m.col_input(), props.row.tokens_input],
      [m.col_output(), props.row.tokens_output],
      [m.col_cache_read(), props.row.tokens_cache_read],
      [m.col_cache_write(), props.row.tokens_cache_write],
    ] as const;
  return (
    <Tooltip placement="top" openDelay={200}>
      <Tooltip.Trigger
        as="span"
        tabindex={0}
        class="cursor-help underline decoration-dotted decoration-ink-3/50 underline-offset-2 focus-visible:outline-2 focus-visible:outline-accent"
      >
        {compact(tokensOf(props.row))}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content class={cn(tooltipClass, "px-3 py-2 tabular")}>
          <dl class="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
            <For each={parts()}>
              {(part) => (
                <>
                  <dt class="opacity-75">{part[0]}</dt>
                  <dd class="text-right">{count(part[1])}</dd>
                </>
              )}
            </For>
          </dl>
          <Show when={share() !== undefined}>
            <p class="mt-1.5 border-t border-page/20 pt-1.5 opacity-75">
              {m.tokens_cache_share({ share: percent(share() ?? 0) })}
            </p>
          </Show>
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip>
  );
}
