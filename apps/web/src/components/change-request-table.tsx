import { Link } from "@tanstack/solid-router";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide";
import { For, Show } from "solid-js";
import type {
  ChangeRequestPage,
  ChangeRequestRow,
  ChangeRequestSort,
} from "../lib/api.ts";
import { count, relative, usd } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { ProjectPath } from "./project-path.tsx";
import { ChangeRequestStateBadge } from "./run-state.tsx";
import { Button } from "./ui/button.tsx";

type Sorting = {
  sort: ChangeRequestSort;
  dir: "asc" | "desc";
  onSort: (sort: ChangeRequestSort, dir: "asc" | "desc") => void;
};

const cost = (value: number, lower: boolean) =>
  `${lower ? "≥ " : ""}${usd(value)}`;

/** The title, or `!iid` when only comments were received. */
function Title(props: { row: ChangeRequestRow }) {
  return (
    <Link
      to="/change-requests/$id"
      params={{ id: String(props.row.id) }}
      class="group flex min-w-0 items-baseline gap-2"
    >
      <span class="shrink-0 font-mono text-[13px] text-ink-3">
        !{props.row.iid}
      </span>
      <span class="truncate text-ink group-hover:text-accent-ink">
        {props.row.title ?? ""}
      </span>
    </Link>
  );
}

/**
 * One page of Change Requests with their cost in the range and in total,
 * sortable by the headers, or by a control on phones.
 */
export function ChangeRequestTable(
  props: Sorting & {
    page: ChangeRequestPage;
    pageNumber: number;
    onPage: (page: number) => void;
    showProject?: boolean;
  },
) {
  const header = (key: ChangeRequestSort, label: string, hidden = "") => (
    <th
      scope="col"
      class={["px-3 py-2.5 text-right font-medium last:pr-5", hidden]}
      aria-sort={
        props.sort === key
          ? props.dir === "desc"
            ? "descending"
            : "ascending"
          : "none"
      }
    >
      <button
        type="button"
        class={[
          "inline-flex items-center gap-1 hover:text-ink",
          { "text-ink": props.sort === key },
        ]}
        onClick={() =>
          props.onSort(
            key,
            props.sort === key && props.dir === "desc" ? "asc" : "desc",
          )
        }
      >
        {label}
        <Show when={props.sort === key}>
          <Icon
            icon={props.dir === "desc" ? ArrowDown : ArrowUp}
            class="size-3"
          />
        </Show>
      </button>
    </th>
  );
  const from = () => (props.pageNumber - 1) * props.page.pageSize + 1;
  const to = () =>
    Math.min(props.page.total, props.pageNumber * props.page.pageSize);
  const last = () =>
    Math.max(1, Math.ceil(props.page.total / props.page.pageSize));

  return (
    <>
      {/* Phones: one card per Change Request */}
      <ul class="divide-y divide-line border-t border-line md:hidden">
        <For each={props.page.rows} keyed={(row) => row.id}>
          {(row) => (
            <li class="px-5 py-3">
              <div class="flex items-baseline justify-between gap-3">
                <Title row={row()} />
                <span class="shrink-0 text-sm font-semibold tabular">
                  {cost(row().cost, row().costIsLowerBound)}
                </span>
              </div>
              <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2 tabular">
                <ChangeRequestStateBadge state={row().state} />
                <Show when={props.showProject}>
                  <ProjectPath path={row().projectPath} class="min-w-0" />
                </Show>
                <span>
                  {count(row().runs)} {m.col_runs().toLowerCase()}
                </span>
                <span>
                  {m.col_total_cost()}{" "}
                  {cost(row().totalCost, row().totalIsLowerBound)}
                </span>
              </div>
            </li>
          )}
        </For>
      </ul>
      {/* Wider screens: every column */}
      <div class="scrollbar-thin overflow-x-auto max-md:hidden">
        <table class="w-full text-sm whitespace-nowrap">
          <thead class="border-y border-line bg-raised/40 text-xs text-ink-3">
            <tr>
              <th scope="col" class="py-2.5 pr-3 pl-5 text-left font-medium">
                {m.col_change_request()}
              </th>
              <Show when={props.showProject}>
                <th
                  scope="col"
                  class="px-3 py-2.5 text-left font-medium max-lg:hidden"
                >
                  {m.col_project()}
                </th>
              </Show>
              <th scope="col" class="px-3 py-2.5 text-left font-medium">
                {m.col_state()}
              </th>
              {header("runs", m.col_runs())}
              {header("findings", m.col_findings(), "max-xl:hidden")}
              {header("last", m.col_last_run(), "max-lg:hidden")}
              {header("total", m.col_total_cost(), "max-lg:hidden")}
              {header("cost", m.col_cost_range())}
            </tr>
          </thead>
          <tbody class="divide-y divide-line tabular">
            <For each={props.page.rows} keyed={(row) => row.id}>
              {(row) => (
                <tr class="transition-colors hover:bg-raised/50">
                  <td class="max-w-[28rem] py-2.5 pr-3 pl-5">
                    <Title row={row()} />
                  </td>
                  <Show when={props.showProject}>
                    <td class="max-w-[16rem] px-3 py-2.5 max-lg:hidden">
                      <Link
                        to="/projects/$id"
                        params={{ id: String(row().projectId) }}
                        class="hover:text-accent-ink"
                      >
                        <ProjectPath
                          path={row().projectPath}
                          class="text-[13px]"
                        />
                      </Link>
                    </td>
                  </Show>
                  <td class="px-3 py-2.5">
                    <ChangeRequestStateBadge state={row().state} />
                  </td>
                  <td class="px-3 py-2.5 text-right">{count(row().runs)}</td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-xl:hidden">
                    {count(row().findings)}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-lg:hidden">
                    {relative(row().lastRunAt) ?? m.relative_just_now()}
                  </td>
                  <td class="px-3 py-2.5 text-right text-ink-2 max-lg:hidden">
                    {cost(row().totalCost, row().totalIsLowerBound)}
                  </td>
                  <td class="py-2.5 pr-5 pl-3 text-right font-medium">
                    {cost(row().cost, row().costIsLowerBound)}
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
      <Show when={props.page.total > props.page.pageSize}>
        <nav class="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-xs text-ink-2 tabular">
          <span>
            {m.page_range({
              from: count(from()),
              to: count(to()),
              total: count(props.page.total),
            })}
          </span>
          <div class="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              aria-label={m.page_prev()}
              disabled={props.pageNumber <= 1}
              onClick={() => props.onPage(props.pageNumber - 1)}
            >
              <Icon icon={ChevronLeft} class="size-3.5" />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label={m.page_next()}
              disabled={props.pageNumber >= last()}
              onClick={() => props.onPage(props.pageNumber + 1)}
            >
              <Icon icon={ChevronRight} class="size-3.5" />
            </Button>
          </div>
        </nav>
      </Show>
    </>
  );
}
