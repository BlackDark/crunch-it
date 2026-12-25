import type { UseQueryResult } from "@tanstack/solid-query";
import { ChevronLeft, ChevronRight } from "lucide";
import { createEffect, Show } from "solid-js";
import { count } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { Button } from "./ui/button.tsx";

/** Rows per page of the lists paged in the browser, as the server pages the rest. */
export const pageSize = 25;

/**
 * Leaves a page past the end, from an old link or a list that shrank: its
 * empty answer would read as an empty list. A stale answer waits for the new
 * one, since the list may have grown.
 */
export function useFirstPageWhenPast(
  page: () => number,
  list: UseQueryResult<{ rows: unknown[] }>,
  goFirst: () => void,
) {
  createEffect(
    () =>
      page() > 1 &&
      list.isSuccess &&
      !list.isStale &&
      list.data.rows.length === 0,
    (past) => {
      if (past) goFirst();
    },
  );
}

/** "26–50 of 230" with previous and next; hidden when one page holds all. */
export function Pager(props: {
  total: number;
  pageSize: number;
  page: number;
  onPage: (page: number) => void;
}) {
  const from = () => (props.page - 1) * props.pageSize + 1;
  const to = () => Math.min(props.total, props.page * props.pageSize);
  const last = () => Math.max(1, Math.ceil(props.total / props.pageSize));
  return (
    <Show when={props.total > props.pageSize}>
      <div class="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-xs text-ink-2 tabular">
        <span>
          {m.page_range({
            from: count(from()),
            to: count(to()),
            total: count(props.total),
          })}
        </span>
        <div class="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            aria-label={m.page_prev()}
            inactive={props.page <= 1}
            onClick={() => props.onPage(props.page - 1)}
          >
            <Icon icon={ChevronLeft} class="size-3.5" />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={m.page_next()}
            inactive={props.page >= last()}
            onClick={() => props.onPage(props.page + 1)}
          >
            <Icon icon={ChevronRight} class="size-3.5" />
          </Button>
        </div>
      </div>
    </Show>
  );
}
