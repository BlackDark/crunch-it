import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import type {
  ChangeRequestPage,
  ChangeRequestRow,
  ChangeRequestSort,
} from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import { cost, count, relative } from "../lib/format.ts";
import { runsCount } from "../lib/labels.ts";
import { m } from "../paraglide/messages.js";
import { ChangeRequestTitle } from "./change-request-title.tsx";
import { Pager } from "./pager.tsx";
import { ProjectLink, ProjectPath } from "./project-path.tsx";
import { ChangeRequestStateBadge } from "./run-state.tsx";
import { SortHeader } from "./sort-button.tsx";
import { Segmented } from "./ui/segmented.tsx";

type Sorting = {
  sort: ChangeRequestSort;
  dir: "asc" | "desc";
  onSort: (sort: ChangeRequestSort, dir: "asc" | "desc") => void;
};

/** The title, or "Untitled" when only comments were received. */
function Title(props: { row: ChangeRequestRow }) {
  return (
    <Link
      to="/change-requests/$id"
      params={{ id: String(props.row.id) }}
      class="block min-w-0 rounded-sm text-ink hover:text-accent-ink"
    >
      <ChangeRequestTitle
        iid={props.row.iid}
        title={props.row.title}
        iidClass="text-ink-3"
      />
    </Link>
  );
}

/** `@name`; the placeholder when unknown or hidden from the viewer. */
function Author(props: { row: ChangeRequestRow }) {
  return (
    <Show
      when={"author" in props.row}
      fallback={
        <span class="text-ink-3" title={m.author_hidden()}>
          <span aria-hidden="true">{m.placeholder()}</span>
          <span class="sr-only">{m.author_hidden()}</span>
        </span>
      }
    >
      <Show
        when={props.row.author}
        fallback={
          <span class="text-ink-3" title={m.author_unknown()}>
            <span aria-hidden="true">{m.placeholder()}</span>
            <span class="sr-only">{m.author_unknown()}</span>
          </span>
        }
      >
        {(name) => <span class="text-ink-2">@{name()}</span>}
      </Show>
    </Show>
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
    /** An author column, with `showAuthors` on. */
    showAuthor?: boolean;
    /** Show only the first rows, without paging. */
    limit?: number;
  },
) {
  const header = (
    key: ChangeRequestSort,
    label: string,
    hidden = "",
    align = "text-right",
  ) => (
    <SortHeader
      label={label}
      active={props.sort === key}
      desc={props.dir === "desc"}
      class={cn("last:pr-5", align, hidden)}
      onClick={() =>
        props.onSort(
          key,
          props.sort === key && props.dir === "desc" ? "asc" : "desc",
        )
      }
    />
  );
  // The title keeps room to read. Below 1024px the last Run and total cost
  // hide; below 1280px the Project and Findings too. A Project column takes
  // the room of the total cost up to 1536px, and the author shows from there.
  const findingsHidden = "max-xl:hidden";
  const lastHidden = "max-lg:hidden";
  const totalHidden = () =>
    props.showProject ? "max-lg:hidden xl:max-2xl:hidden" : "max-lg:hidden";
  const rows = () =>
    props.limit === undefined
      ? props.page.rows
      : props.page.rows.slice(0, props.limit);

  return (
    <>
      {/* Phones: one card per Change Request, sorted by a control */}
      <div class="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5 md:hidden">
        <span class="text-xs text-ink-3">{m.sort_label()}</span>
        <Segmented<ChangeRequestSort>
          label={m.sort_label()}
          value={props.sort}
          onChange={(key) => props.onSort(key, "desc")}
          options={[
            { value: "last", label: m.col_last_run() },
            { value: "cost", label: m.col_cost() },
          ]}
        />
      </div>
      <ul class="divide-y divide-line border-t border-line text-sm md:hidden">
        <For each={rows()} keyed={(row) => row.id}>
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
                <Show when={props.showAuthor && row().author}>
                  <Author row={row()} />
                </Show>
                <Show when={props.showProject}>
                  <ProjectPath path={row().projectPath} class="min-w-0" />
                </Show>
                <span>{runsCount(row().runs)}</span>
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
                  class="px-3 py-2.5 text-left font-medium max-xl:hidden"
                >
                  {m.col_project()}
                </th>
              </Show>
              <Show when={props.showAuthor}>
                {header(
                  "author",
                  m.col_author(),
                  "max-2xl:hidden",
                  "text-left",
                )}
              </Show>
              <th scope="col" class="px-3 py-2.5 text-left font-medium">
                {m.col_state()}
              </th>
              {header("runs", m.col_runs())}
              {header("findings", m.col_findings(), findingsHidden)}
              {header("last", m.col_last_run(), lastHidden)}
              {header("total", m.col_total_cost(), totalHidden())}
              {header("cost", m.col_cost_range())}
            </tr>
          </thead>
          {/* Baselines line up the mono Project path with the text beside it. */}
          <tbody class="divide-y divide-line tabular [&_td]:align-baseline">
            <For each={rows()} keyed={(row) => row.id}>
              {(row) => (
                <tr class="transition-colors hover:bg-raised/50">
                  {/* The title takes the room the other columns leave, and
                      truncates in it, so the table never scrolls sideways. */}
                  <td class="w-full max-w-0 min-w-64 py-2.5 pr-3 pl-5">
                    <Title row={row()} />
                  </td>
                  <Show when={props.showProject}>
                    <td class="max-w-[14rem] px-3 py-2.5 max-xl:hidden 2xl:max-w-[16rem]">
                      <ProjectLink
                        id={row().projectId}
                        path={row().projectPath}
                        class="block"
                      />
                    </td>
                  </Show>
                  <Show when={props.showAuthor}>
                    <td class="max-w-[12rem] truncate px-3 py-2.5 max-2xl:hidden">
                      <Author row={row()} />
                    </td>
                  </Show>
                  <td class="px-3 py-2.5">
                    <ChangeRequestStateBadge state={row().state} />
                  </td>
                  <td class="px-3 py-2.5 text-right">{count(row().runs)}</td>
                  <td
                    class={[
                      "px-3 py-2.5 text-right text-ink-2",
                      findingsHidden,
                    ]}
                  >
                    {count(row().findings)}
                  </td>
                  <td class={["px-3 py-2.5 text-right text-ink-2", lastHidden]}>
                    {relative(row().lastRunAt)}
                  </td>
                  <td
                    class={["px-3 py-2.5 text-right text-ink-2", totalHidden()]}
                  >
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
      <Show when={props.limit === undefined}>
        <Pager
          total={props.page.total}
          pageSize={props.page.pageSize}
          page={props.pageNumber}
          onPage={props.onPage}
        />
      </Show>
    </>
  );
}
