import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import { Wallet } from "lucide";
import {
  createMemo,
  createSignal,
  Errored,
  For,
  Loading,
  onCleanup,
  Show,
} from "solid-js";
import { z } from "zod";
import {
  CapMeters,
  fullestRatio,
  isReached,
  metersOf,
} from "../../components/cap-meter.tsx";
import { FilterBar, Page, PageHeader } from "../../components/page.tsx";
import { Pager } from "../../components/pager.tsx";
import {
  EmptyState,
  ErrorCard,
  FilteredEmptyState,
} from "../../components/states.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { SearchInput } from "../../components/ui/search-input.tsx";
import { Segmented } from "../../components/ui/segmented.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { overviewQuery } from "../../lib/api.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

const scopes = ["all", "project", "group"] as const;
const levels = ["all", "near", "reached"] as const;
const pageSize = 25;
const nearRatio = 0.8;

export const Route = createFileRoute("/_app/budgets")({
  validateSearch: z.object({
    scope: z.enum(scopes).default("all").catch("all"),
    level: z.enum(levels).default("all").catch("all"),
    q: z.string().optional().catch(undefined),
    page: z.number().int().positive().default(1).catch(1),
  }),
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(overviewQuery());
  },
  component: BudgetsPage,
});

function BudgetsPage() {
  const retry = useRetry();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const overview = useQuery(() => overviewQuery());
  const filter = (change: Record<string, unknown>) =>
    navigate({ search: (prev) => ({ ...prev, ...change, page: 1 }) });
  const [typed, setTyped] = createSignal(() => search().q ?? "");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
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

  const all = createMemo(() =>
    overview.data.caps
      .filter((status) => metersOf(status).length > 0)
      .sort((a, b) => fullestRatio(b) - fullestRatio(a)),
  );
  const shown = createMemo(() => {
    const q = search().q?.toLowerCase();
    return all().filter(
      (status) =>
        (search().scope === "all" || status.scope === search().scope) &&
        (search().level === "all" ||
          (search().level === "reached"
            ? isReached(status)
            : fullestRatio(status) >= nearRatio)) &&
        (!q || status.name.toLowerCase().includes(q)),
    );
  });
  // A page past the end, from an old link or a narrower filter, shows the last one.
  const pageNumber = () =>
    Math.min(search().page, Math.max(1, Math.ceil(shown().length / pageSize)));
  const page = () =>
    shown().slice((pageNumber() - 1) * pageSize, pageNumber() * pageSize);
  const filtered = () =>
    Boolean(search().q) || search().scope !== "all" || search().level !== "all";
  const clearFilters = () => {
    setTyped("");
    clearTimeout(timer);
    filter({ q: undefined, scope: undefined, level: undefined });
  };

  return (
    <Page>
      <PageHeader title={m.caps_title()} subtitle={m.budgets_subtitle()} />
      <FilterBar
        range={
          <Segmented
            label={m.budgets_level()}
            value={search().level}
            onChange={(level) => filter({ level })}
            options={[
              { value: "all", label: m.budgets_level_all() },
              { value: "near", label: m.budgets_level_near() },
              { value: "reached", label: m.budgets_level_reached() },
            ]}
            class="max-sm:flex max-sm:w-full max-sm:[&>*]:flex-1"
          />
        }
      >
        <SearchInput
          label={m.budgets_search()}
          value={typed()}
          onInput={onSearch}
          class="max-sm:col-span-2 sm:w-52"
        />
        <Segmented
          label={m.budgets_scope()}
          value={search().scope}
          onChange={(scope) => filter({ scope })}
          options={[
            { value: "all", label: m.budgets_scope_all() },
            { value: "project", label: m.budgets_scope_project() },
            { value: "group", label: m.budgets_scope_group() },
          ]}
          class="max-sm:col-span-2 max-sm:flex max-sm:[&>*]:flex-1"
        />
      </FilterBar>
      <Errored
        fallback={(error, reset) => (
          <ErrorCard error={error()} retry={() => retry(reset)} />
        )}
      >
        <Card>
          <CardHeader
            title={m.caps_title()}
            subtitle={m.caps_summary({
              reached: all().filter(isReached).length,
              total: all().length,
            })}
          />
          <Loading fallback={<Skeleton class="mx-5 mb-5 h-96 rounded-lg" />}>
            <Show
              when={shown().length > 0}
              fallback={
                <Show
                  when={filtered()}
                  fallback={
                    <EmptyState
                      icon={Wallet}
                      title={m.caps_none()}
                      class="py-10"
                    />
                  }
                >
                  <FilteredEmptyState
                    title={m.budgets_none_filtered()}
                    onClear={clearFilters}
                  />
                </Show>
              }
            >
              <div class="grid border-t border-line px-5 lg:grid-cols-2 lg:gap-x-10 [&>*]:border-b [&>*]:border-line">
                <For
                  each={page()}
                  keyed={(status) => `${status.scope}:${status.name}`}
                >
                  {(status) => <CapMeters status={status()} />}
                </For>
              </div>
              <Pager
                total={shown().length}
                pageSize={pageSize}
                page={pageNumber()}
                onPage={(page) =>
                  navigate({ search: (prev) => ({ ...prev, page }) })
                }
              />
            </Show>
          </Loading>
        </Card>
      </Errored>
    </Page>
  );
}
