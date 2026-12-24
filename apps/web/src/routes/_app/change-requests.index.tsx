import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import { Errored, Loading, Show } from "solid-js";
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
  SilentSkipsToggle,
} from "../../components/page.tsx";
import { useFirstPageWhenPast } from "../../components/pager.tsx";
import {
  ProjectSelect,
  useProjectFilter,
} from "../../components/project-filter.tsx";
import {
  EmptyState,
  ErrorCard,
  FilteredEmptyState,
} from "../../components/states.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { SearchInput } from "../../components/ui/search-input.tsx";
import { Select } from "../../components/ui/select.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  type ChangeRequestSort,
  type ChangeRequestState,
  changeRequestsQuery,
} from "../../lib/api.ts";
import { shortDay } from "../../lib/format.ts";
import { changeRequestStateLabel } from "../../lib/labels.ts";
import { ranges, window } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import { useSearchText } from "../../lib/search-text.ts";
import { m } from "../../paraglide/messages.js";

const states = [
  "opened",
  "merged",
  "closed",
  "locked",
  "unknown",
] as const satisfies readonly ChangeRequestState[];
const sorts = [
  "cost",
  "total",
  "runs",
  "findings",
  "last",
  "author",
] as const satisfies readonly ChangeRequestSort[];

export const Route = createFileRoute("/_app/change-requests/")({
  validateSearch: z.object({
    range: z.enum(ranges).default("30").catch("30"),
    project: z.number().int().optional().catch(undefined),
    state: z.enum(states).optional().catch(undefined),
    q: z.string().optional().catch(undefined),
    author: z.string().min(1).optional().catch(undefined),
    sort: z.enum(sorts).default("last").catch("last"),
    dir: z.enum(["asc", "desc"]).default("desc").catch("desc"),
    silent: z.boolean().optional().catch(undefined),
    page: z.number().int().positive().default(1).catch(1),
  }),
  component: ChangeRequestsPage,
});

function ChangeRequestsPage() {
  const retry = useRetry();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const projects = useProjectFilter(() => search().project);
  const showAuthors = useShowAuthors();
  const author = () => (showAuthors() ? search().author : undefined);
  const query = () => ({
    ...window(search().range),
    project: projects.id(),
    author: author(),
    state: search().state,
    q: search().q,
    // An old link sorted by author falls back to the default without `showAuthors`.
    sort: search().sort === "author" && !showAuthors() ? "last" : search().sort,
    dir: search().dir,
    silent: search().silent === true,
    page: search().page,
  });
  const list = useQuery(() => changeRequestsQuery(query()));
  // Every filter starts again on the first page.
  const filter = (change: Record<string, unknown>, replace = false) =>
    navigate({
      search: (prev) => ({ ...prev, page: 1, ...change }),
      replace,
      resetScroll: false,
    });
  const searchText = useSearchText(
    () => search().q,
    (q) => filter({ q }, true),
  );

  useFirstPageWhenPast(
    () => search().page,
    list,
    () => filter({}, true),
  );

  const filtered = () =>
    Boolean(
      search().q ||
        search().state ||
        search().silent ||
        projects.id() !== undefined ||
        author(),
    );
  const onlySearch = () =>
    Boolean(search().q) &&
    !search().state &&
    !search().silent &&
    projects.id() === undefined &&
    !author();
  const clearFilters = () => {
    searchText.clear();
    filter({
      q: undefined,
      state: undefined,
      project: undefined,
      author: undefined,
      silent: undefined,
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
          value={searchText.text()}
          onInput={searchText.onInput}
          maxLength={200}
          class="sm:w-52"
        />
        <Select
          label={m.col_state()}
          value={search().state ?? "all"}
          onChange={(value) =>
            filter({ state: value === "all" ? undefined : value })
          }
          options={[
            { value: "all", label: m.cr_state_all() },
            ...states.map((state) => ({
              value: state,
              label: changeRequestStateLabel(state),
            })),
          ]}
          class="w-full sm:w-36"
        />
        <ProjectSelect
          projects={projects.projects()}
          value={projects.id()}
          onChange={(project) => filter({ project })}
        />
        <AuthorSelect
          {...window(search().range)}
          value={author()}
          onChange={(value) => filter({ author: value })}
        />
        <SilentSkipsToggle
          value={search().silent === true}
          onChange={(silent) => filter({ silent: silent || undefined })}
        />
      </FilterBar>
      <AuthorNotice author={author()} />
      <Errored
        fallback={(error, reset) => (
          <ErrorCard error={error()} retry={() => retry(reset)} />
        )}
      >
        <Card>
          <CardHeader
            title={`${shortDay(query().since)} – ${shortDay(query().until)}`}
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
                      title={
                        onlySearch()
                          ? m.cr_none_search({ q: search().q ?? "" })
                          : m.cr_none_filtered()
                      }
                      onClear={clearFilters}
                    />
                  </Show>
                }
              >
                <ChangeRequestTable
                  page={list.data}
                  pageNumber={search().page}
                  onPage={(page) => filter({ page })}
                  sort={query().sort}
                  dir={search().dir}
                  onSort={(sort, dir) => filter({ sort, dir })}
                  showProject={projects.id() === undefined}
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
