import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import { createSignal, Errored, Loading, Show } from "solid-js";
import { z } from "zod";
import {
  AuthorNotice,
  AuthorSelect,
  useShowAuthors,
} from "../../components/author-filter.tsx";
import { ChangeRequestTable } from "../../components/change-request-table.tsx";
import {
  FilterBar,
  Page,
  PageHeader,
  RangeFilter,
} from "../../components/page.tsx";
import {
  EmptyState,
  ErrorState,
  FilteredEmptyState,
} from "../../components/states.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { SearchInput } from "../../components/ui/search-input.tsx";
import { Select } from "../../components/ui/select.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { changeRequestsQuery, projectsQuery } from "../../lib/api.ts";
import { shortDay } from "../../lib/format.ts";
import { ranges, window } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

const states = ["opened", "merged", "closed", "locked", "unknown"] as const;
const sorts = ["cost", "total", "runs", "findings", "last", "author"] as const;

export const Route = createFileRoute("/_app/change-requests/")({
  validateSearch: z.object({
    range: z.enum(ranges).default("30").catch("30"),
    project: z.number().int().optional().catch(undefined),
    state: z.enum(states).optional().catch(undefined),
    q: z.string().optional().catch(undefined),
    author: z.string().min(1).optional().catch(undefined),
    sort: z.enum(sorts).default("cost").catch("cost"),
    dir: z.enum(["asc", "desc"]).default("desc").catch("desc"),
    page: z.number().int().positive().default(1).catch(1),
  }),
  component: ChangeRequestsPage,
});

function ChangeRequestsPage() {
  const retry = useRetry();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const projects = useQuery(() => projectsQuery());
  const project = () => projects.data?.find((p) => p.id === search().project);
  const showAuthors = useShowAuthors();
  const author = () => (showAuthors() ? search().author : undefined);
  const query = () => ({
    ...window(search().range),
    project: project()?.id,
    author: author(),
    state: search().state,
    q: search().q,
    // An old link sorted by author falls back to cost without `showAuthors`.
    sort: search().sort === "author" && !showAuthors() ? "cost" : search().sort,
    dir: search().dir,
    page: search().page,
  });
  const list = useQuery(() => changeRequestsQuery(query()));
  // Every filter starts again on the first page.
  const filter = (change: Record<string, unknown>) =>
    navigate({ search: (prev) => ({ ...prev, ...change, page: 1 }) });
  const [typed, setTyped] = createSignal(search().q ?? "");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onSearch = (value: string) => {
    setTyped(value);
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        navigate({
          search: (prev) => ({
            ...prev,
            q: value.trim() || undefined,
            page: 1,
          }),
          replace: true,
        }),
      250,
    );
  };

  const filtered = () =>
    Boolean(
      search().q || search().state || project() !== undefined || author(),
    );
  const clearFilters = () => {
    setTyped("");
    clearTimeout(timer);
    filter({
      q: undefined,
      state: undefined,
      project: undefined,
      author: undefined,
    });
  };

  return (
    <Page>
      <PageHeader title={m.cr_title()} subtitle={m.cr_subtitle()} />
      <FilterBar
        range={
          <RangeFilter
            value={search().range}
            onChange={(range) => filter({ range })}
          />
        }
      >
        <SearchInput
          label={m.cr_search()}
          value={typed()}
          onInput={onSearch}
          class="col-span-2 sm:w-52"
        />
        <Select
          label={m.col_state()}
          value={search().state ?? "all"}
          onChange={(value) =>
            filter({ state: value === "all" ? undefined : value })
          }
          options={[
            { value: "all", label: m.cr_state_all() },
            { value: "opened", label: m.cr_state_opened() },
            { value: "merged", label: m.cr_state_merged() },
            { value: "closed", label: m.cr_state_closed() },
            { value: "locked", label: m.cr_state_locked() },
            { value: "unknown", label: m.cr_state_unknown() },
          ]}
          class="w-full sm:w-36"
        />
        <Select
          label={m.col_project()}
          value={String(project()?.id ?? "all")}
          onChange={(value) =>
            filter({ project: value === "all" ? undefined : Number(value) })
          }
          options={[
            { value: "all", label: m.all_projects() },
            ...(projects.data ?? []).map((p) => ({
              value: String(p.id),
              label: p.path,
              mono: true,
            })),
          ]}
          class="w-full sm:w-48"
        />
        <AuthorSelect
          {...window(search().range)}
          value={author()}
          onChange={(value) => filter({ author: value })}
        />
      </FilterBar>
      <AuthorNotice author={author()} />
      <Errored
        fallback={(error, reset) => (
          <ErrorState error={error()} retry={() => retry(reset)} />
        )}
      >
        <Card>
          <CardHeader
            title={m.cr_title()}
            subtitle={`${shortDay(query().since)} – ${shortDay(query().until)}`}
          />
          <Loading fallback={<Skeleton class="mx-5 mb-5 h-96 rounded-lg" />}>
            <div
              class={[
                "transition-opacity",
                { "opacity-60": list.isFetching && !list.isLoading },
              ]}
            >
              <Show
                when={list.data.rows.length > 0}
                fallback={
                  <Show
                    when={filtered()}
                    fallback={<EmptyState title={m.cr_none()} />}
                  >
                    <FilteredEmptyState
                      title={m.cr_none_filtered()}
                      onClear={clearFilters}
                    />
                  </Show>
                }
              >
                <ChangeRequestTable
                  page={list.data}
                  pageNumber={search().page}
                  onPage={(page) =>
                    navigate({ search: (prev) => ({ ...prev, page }) })
                  }
                  sort={query().sort}
                  dir={search().dir}
                  onSort={(sort, dir) => filter({ sort, dir })}
                  showProject={project() === undefined}
                  showAuthor={showAuthors()}
                />
              </Show>
            </div>
          </Loading>
        </Card>
      </Errored>
    </Page>
  );
}
