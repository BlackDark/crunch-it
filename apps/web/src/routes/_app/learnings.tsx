import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { ToggleGroup } from "@kobalte/core/toggle-group";
import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import {
  Ban,
  Check,
  Clock,
  ExternalLink,
  FolderUp,
  GitPullRequest,
  Lock,
  NotebookPen,
  Pencil,
  Play,
  RotateCcw,
  Users,
  X,
} from "lucide";
import {
  createEffect,
  createMemo,
  createSignal,
  Errored,
  For,
  Loading,
  Show,
} from "solid-js";
import { z } from "zod";
import { Icon } from "../../components/icon.tsx";
import { NewLearning } from "../../components/new-learning.tsx";
import { BackLink, Page, PageHeader } from "../../components/page.tsx";
import {
  ProjectSelect,
  useProjectFilter,
} from "../../components/project-filter.tsx";
import { ProjectPath } from "../../components/project-path.tsx";
import { RuleField, ruleReady } from "../../components/rule-field.tsx";
import { SeverityBadge } from "../../components/run-state.tsx";
import {
  EmptyState,
  ErrorCard,
  FilteredEmptyState,
  InlineError,
} from "../../components/states.tsx";
import { Badge } from "../../components/ui/badge.tsx";
import { Button, buttonVariants } from "../../components/ui/button.tsx";
import { Card } from "../../components/ui/card.tsx";
import { menuContentClass, menuItemClass } from "../../components/ui/menu.tsx";
import { SearchInput } from "../../components/ui/search-input.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { announce } from "../../lib/announce.ts";
import {
  groupsQuery,
  type Learning,
  type LearningState,
  learningsQuery,
  type Project,
  projectsQuery,
} from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { focusMain, useRecoverFocus } from "../../lib/focus.ts";
import { dateTime, relative } from "../../lib/format.ts";
import {
  useEditLearning,
  useIsChanging,
  useLearningAction,
  usePromoteLearning,
  useRestoreReset,
} from "../../lib/learning-actions.ts";
import { ownerOf, scopeLearnings } from "../../lib/learning-scope.ts";
import { dayMs } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

const filters = ["pending", "active", "disabled", "expired", "all"] as const;
type Filter = (typeof filters)[number];

export const Route = createFileRoute("/_app/learnings")({
  validateSearch: z.object({
    state: z.enum(filters).default("pending").catch("pending"),
    q: z.string().optional().catch(undefined),
    project: z.coerce.number().int().optional().catch(undefined),
    id: z.coerce.number().int().optional().catch(undefined),
  }),
  loader: ({ context }) =>
    void context.queryClient.prefetchQuery(learningsQuery()),
  component: LearningsPage,
});

const stateLabel: Record<LearningState, () => string> = {
  pending: m.state_pending,
  active: m.state_active,
  disabled: m.state_disabled,
  expired: m.state_expired,
};
const stateTone = {
  pending: "accent",
  active: "good",
  disabled: "neutral",
  expired: "neutral",
} as const;
const filterLabel: Record<Filter, () => string> = {
  ...stateLabel,
  all: m.state_all,
};

/** Pending Learnings expire this many days after they are proposed. */
const pendingDays = 30;
const expiresAt = (created: string) =>
  new Date(Date.parse(created) + pendingDays * dayMs).toISOString();

/** The list beside the selected Learning, filling the height from 1024px. */
const columnsClass =
  "grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(22rem,28rem)_1fr] lg:gap-6";

function LearningsPage() {
  const retry = useRetry();
  const learnings = useQuery(() => learningsQuery());
  const search = Route.useSearch();
  // Only the Project filter and New Learning need these: they never hold the page.
  const projects = useProjectFilter(() => search().project);
  const header = () => <LearningsHeader projects={projects.projects()} />;
  return (
    <Page class="lg:flex lg:h-dvh lg:flex-col lg:pb-6">
      <Errored
        fallback={(error, reset) => (
          <>
            {header()}
            <ErrorCard error={error()} retry={() => retry(reset)} />
          </>
        )}
      >
        <Loading
          fallback={
            <>
              {header()}
              <div class={columnsClass}>
                <Skeleton class="rounded-card max-lg:h-[60dvh]" />
                <Skeleton class="rounded-card max-lg:hidden" />
              </div>
            </>
          }
        >
          <Body
            all={learnings.data}
            projects={projects.projects()}
            project={projects.id()}
          />
        </Loading>
      </Errored>
    </Page>
  );
}

/** The page's heading, with the way to add a Learning. */
function LearningsHeader(props: { projects: Project[] }) {
  const navigate = Route.useNavigate();
  return (
    <PageHeader title={m.learnings_title()} subtitle={m.learnings_subtitle()}>
      <NewLearning
        projects={props.projects}
        onCreated={(id) =>
          navigate({ search: (prev) => ({ ...prev, state: "active", id }) })
        }
      />
    </PageHeader>
  );
}

function Body(props: {
  all: Learning[];
  projects: Project[];
  /** The Project filter; one the user can no longer see filters nothing. */
  project: number | undefined;
}) {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const filter = (change: Record<string, unknown>, replace = false) =>
    navigate({
      search: (prev) => ({ ...prev, ...change }),
      replace,
      resetScroll: false,
    });
  const projects = useQuery(() => projectsQuery());
  const scoped = createMemo(() => {
    const project = props.project;
    // Only the Projects tell which groups are above one without Learnings of
    // its own, so that case waits for them, or shows why they are missing.
    const known =
      project === undefined || props.all.some((l) => l.project?.id === project);
    return scopeLearnings(props.all, known ? props.projects : projects.data, {
      project,
      q: search().q,
    });
  });
  const counts = createMemo(() => {
    const out: Record<Filter, number> = {
      pending: 0,
      active: 0,
      disabled: 0,
      expired: 0,
      all: 0,
    };
    for (const l of scoped()) {
      out[l.state]++;
      out.all++;
    }
    return out;
  });
  /** A search or Project filter, which the state tabs' counts already reflect. */
  const filtered = () => Boolean(search().q || props.project !== undefined);
  const visible = createMemo(() =>
    scoped().filter(
      (l) => search().state === "all" || l.state === search().state,
    ),
  );
  const selected = createMemo(() =>
    props.all.find((l) => l.id === search().id),
  );

  let list: HTMLUListElement | undefined;
  const row = (id: number) =>
    list?.querySelector<HTMLElement>(`[data-id="${id}"]`);
  const move = (step: number) => {
    const items = visible();
    const focused = document.activeElement?.getAttribute("data-id");
    const from = focused ? Number(focused) : search().id;
    const index = items.findIndex((l) => l.id === from);
    const next = items[Math.min(items.length - 1, Math.max(0, index + step))];
    if (!next) return;
    filter({ id: next.id }, true);
    row(next.id)?.focus();
  };

  // Below 1024px the list and the open Learning take turns, so the focus
  // follows: to the way back, and from there to the row it came from.
  let back: HTMLDivElement | undefined;
  let shown: number | undefined | null = null;
  createEffect(
    () => selected()?.id,
    (id) => {
      const before = shown;
      shown = id;
      if (before === null || matchMedia("(width >= 64rem)").matches) return;
      if (id !== undefined) back?.querySelector("a")?.focus();
      else if (before !== undefined) row(before)?.focus();
    },
  );

  let states: HTMLDivElement | undefined;
  // On phones the row of states scrolls; the chosen or focused one stays in view.
  const centre = (item: HTMLElement | null | undefined) => {
    if (states && item)
      states.scrollLeft =
        item.offsetLeft - (states.clientWidth - item.offsetWidth) / 2;
  };
  createEffect(
    () => search().state,
    (state) => centre(states?.querySelector(`[data-state="${state}"]`)),
  );

  return (
    <>
      <div class={{ "max-lg:hidden": selected() !== undefined }}>
        <LearningsHeader projects={props.projects} />
      </div>
      {/* Phones show the list or one Learning; from it, back as elsewhere. */}
      <Show when={selected()}>
        {(learning) => (
          <div ref={(el) => (back = el)} class="mb-2 lg:hidden">
            <h1 class="sr-only">
              {m.learning_heading({ id: String(learning().id) })}
            </h1>
            <BackLink
              from="/learnings"
              to="/learnings"
              resetScroll={false}
              search={(prev) => ({ ...prev, id: undefined })}
            >
              {m.learnings_back()}
            </BackLink>
          </div>
        )}
      </Show>
      <div class={columnsClass}>
        <Card
          class={cn("flex min-h-0 flex-col overflow-hidden", {
            "max-lg:hidden": selected() !== undefined,
          })}
        >
          <div class="grid grid-cols-1 gap-3 border-b border-line p-3">
            <div class="flex gap-2">
              <SearchInput
                label={m.learnings_search()}
                value={search().q ?? ""}
                onInput={(value) => filter({ q: value || undefined }, true)}
                class="min-w-0 flex-1"
              />
              <ProjectSelect
                projects={props.projects}
                value={props.project}
                onChange={(id) => filter({ project: id })}
                class="w-40 shrink-0"
              />
            </div>
            <ToggleGroup
              ref={(el: HTMLDivElement) => (states = el)}
              aria-label={m.col_state()}
              value={search().state}
              // A click on the chosen state clears it; keep one chosen.
              onChange={(value) => value && filter({ state: value })}
              class="scrollbar-none relative -mx-3 flex gap-1 overflow-x-auto px-3 max-sm:pr-10 max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]"
            >
              <For each={filters}>
                {(filter) => (
                  <ToggleGroup.Item
                    data-state={filter}
                    onFocus={(e: { currentTarget: HTMLElement }) =>
                      centre(e.currentTarget)
                    }
                    value={filter}
                    class="focus-inset flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-raised hover:text-ink data-[pressed]:bg-accent-soft data-[pressed]:text-accent-ink data-[pressed]:ring-1 data-[pressed]:ring-accent data-[pressed]:ring-inset data-[pressed]:hover:bg-accent-soft data-[pressed]:hover:text-accent-ink"
                  >
                    {filterLabel[filter]()}
                    <span class="tabular text-xs">{counts()[filter]}</span>
                  </ToggleGroup.Item>
                )}
              </For>
            </ToggleGroup>
          </div>
          <ul
            ref={(el) => (list = el)}
            aria-label={m.learnings_title()}
            class="scrollbar-thin min-h-0 flex-1 divide-y divide-line overflow-y-auto"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "j") {
                e.preventDefault();
                move(1);
              }
              if (e.key === "ArrowUp" || e.key === "k") {
                e.preventDefault();
                move(-1);
              }
            }}
          >
            <For
              each={visible()}
              keyed={(learning) => learning.id}
              fallback={
                <li>
                  <Show
                    when={!filtered()}
                    fallback={
                      <FilteredEmptyState
                        title={
                          search().q && props.project === undefined
                            ? m.learnings_none_search({ q: search().q ?? "" })
                            : m.learnings_none()
                        }
                        onClear={() =>
                          filter({ q: undefined, project: undefined })
                        }
                      />
                    }
                  >
                    <EmptyState
                      icon={NotebookPen}
                      title={
                        search().state === "pending"
                          ? m.pending_none()
                          : m.learnings_state_none()
                      }
                    >
                      <Show when={search().state !== "all" && counts().all > 0}>
                        <Button
                          size="sm"
                          variant="secondary"
                          class="mt-4"
                          onClick={() => {
                            filter({ state: "all" });
                            focusMain();
                          }}
                        >
                          {m.learnings_show_all({ count: counts().all })}
                        </Button>
                      </Show>
                    </EmptyState>
                  </Show>
                </li>
              }
            >
              {(learning) => (
                <li>
                  <Link
                    from="/learnings"
                    to="/learnings"
                    search={(prev) => ({ ...prev, id: learning().id })}
                    data-id={learning().id}
                    aria-current={
                      search().id === learning().id ? "true" : undefined
                    }
                    class={cn(
                      "focus-inset relative block px-4 py-3 transition-colors hover:bg-raised/60",
                      search().id === learning().id &&
                        "bg-accent-soft/60 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-accent hover:bg-accent-soft/80",
                    )}
                  >
                    <p class="line-clamp-2 text-sm leading-5 text-ink">
                      {learning().text}
                    </p>
                    <div class="mt-1.5 flex min-w-0 items-center gap-2 text-xs text-ink-3">
                      {/* One state's list needs no badge repeating it. */}
                      <Show when={search().state === "all"}>
                        <Badge tone={stateTone[learning().state]}>
                          {stateLabel[learning().state]()}
                        </Badge>
                      </Show>
                      <Show when={learning().scope === "group"}>
                        <Icon
                          icon={Users}
                          class="size-3.5"
                          label={m.scope_group()}
                        />
                      </Show>
                      <ProjectPath path={ownerOf(learning())} class="min-w-0" />
                      <span class="ml-auto shrink-0">
                        {relative(learning().updatedAt)}
                      </span>
                    </div>
                  </Link>
                </li>
              )}
            </For>
          </ul>
          <Show when={visible().length > 0}>
            <p class="border-t border-line px-4 py-2 text-[11px] text-ink-3 max-lg:hidden">
              {m.learnings_keys()}
            </p>
          </Show>
        </Card>

        <Card
          class={cn("min-h-0 overflow-y-auto", {
            "max-lg:hidden": selected() === undefined,
          })}
        >
          <Show
            when={selected()}
            fallback={
              <EmptyState
                icon={NotebookPen}
                title={
                  visible().length > 0
                    ? m.learnings_select()
                    : m.learnings_detail_none()
                }
                class="h-full"
              />
            }
          >
            {(learning) => (
              // Each Learning gets its own draft, messages and errors.
              <Show when={learning().id} keyed>
                <Detail learning={learning()} />
              </Show>
            )}
          </Show>
        </Card>
      </div>
    </>
  );
}

function Detail(props: { learning: Learning }) {
  const action = useLearningAction();
  const edit = useEditLearning();
  const isChanging = useIsChanging();
  const learning = () => props.learning;
  const changing = () => isChanging(learning());
  const [restored, setRestored] = createSignal<{
    restored: number;
    overCap: number;
  }>();
  /** The rule being edited. */
  const [draft, setDraft] = createSignal<string>();
  let editButton: HTMLButtonElement | undefined;
  /** After an action whose own button is gone. */
  const recoverFocus = useRecoverFocus();
  const settle = () => recoverFocus(() => editButton);
  // Each Edit or Cancel starts a new session.
  let session = 0;
  const startEdit = () => {
    session++;
    setDraft(learning().text);
  };
  const cancelEdit = () => {
    session++;
    edit.reset();
    setDraft(undefined);
    settle();
  };
  const save = () => {
    const text = draft();
    if (text === undefined || !ruleReady(text) || changing()) return;
    // Only the session that saved closes; a later one keeps its draft.
    const saving = session;
    edit.mutate({ id: learning().id, text }).then(
      () => {
        announce(m.done_edit());
        if (saving !== session) return;
        setDraft(undefined);
        settle();
      },
      () => {},
    );
  };
  const sourceLabel = () =>
    ({
      command: m.source_command(),
      finding: m.source_finding(),
      cli: m.source_cli(),
      web: m.source_web(),
    })[learning().source];
  const meta = () => [
    {
      label: learning().scope === "group" ? m.col_group() : m.col_project(),
      value: ownerOf(learning()),
      mono: true,
    },
    { label: m.learning_author(), value: `@${learning().author}`, mono: false },
    ...(learning().origin
      ? []
      : [{ label: m.learning_source(), value: sourceLabel(), mono: false }]),
    {
      label: m.learning_created(),
      value: dateTime(learning().createdAt),
      mono: false,
    },
    {
      label: m.learning_confirmed(),
      value: learning().confirmedAt
        ? learning().confirmedBy
          ? m.learning_confirmed_by({
              when: dateTime(learning().confirmedAt as string),
              who: `@${learning().confirmedBy}`,
            })
          : dateTime(learning().confirmedAt as string)
        : m.placeholder(),
      mono: false,
    },
    {
      label: m.learning_applied(),
      value: learning().lastAppliedAt
        ? dateTime(learning().lastAppliedAt as string)
        : m.placeholder(),
      mono: false,
    },
  ];
  const consequence = () => {
    const where = ownerOf(learning());
    switch (learning().state) {
      case "pending":
        return m.learning_next_pending({
          project: where,
          date: dateTime(expiresAt(learning().createdAt)),
        });
      case "active":
        return m.learning_next_active({ project: where });
      case "disabled":
        return m.learning_next_disabled();
      case "expired":
        return m.learning_next_expired();
    }
  };
  const run = (kind: "accept" | "disable" | "enable") => {
    const done = {
      accept: m.done_accept,
      disable: learning().state === "pending" ? m.done_reject : m.done_disable,
      enable: m.done_enable,
    }[kind];
    action.mutate({ id: learning().id, action: kind }).then(
      () => {
        announce(done());
        settle();
      },
      () => {},
    );
  };

  return (
    <article class="flex h-full flex-col">
      <div class="px-5 py-6 sm:px-8 sm:py-8">
        <div class="flex flex-wrap items-center gap-2">
          <Badge tone={stateTone[learning().state]}>
            {stateLabel[learning().state]()}
          </Badge>
          <Badge>
            {learning().scope === "group" ? m.scope_group() : m.scope_project()}
          </Badge>
          <Show when={learning().stale}>
            <Badge tone="warning">
              <Icon icon={Clock} class="size-3" />
              {m.learning_stale()}
            </Badge>
          </Show>
          <span class="text-xs text-ink-3">#{learning().id}</span>
        </div>
        <Show
          when={draft() !== undefined}
          fallback={
            <p class="mt-4 max-w-3xl text-lg leading-7 font-medium whitespace-pre-wrap text-ink sm:text-xl sm:leading-8">
              {learning().text}
            </p>
          }
        >
          <form
            class="mt-4 max-w-3xl"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <RuleField
              value={draft() ?? ""}
              onInput={setDraft}
              onSubmit={save}
              autofocus
            />
            <div class="mt-2 flex gap-2">
              <Button
                type="submit"
                variant="primary"
                disabled={!ruleReady(draft() ?? "")}
                inactive={changing()}
              >
                <Icon icon={Check} />
                {changing() ? m.action_working() : m.action_save()}
              </Button>
              <Button onClick={cancelEdit}>{m.action_cancel()}</Button>
            </div>
            <InlineError
              error={edit.isError ? edit.error : undefined}
              class="mt-3"
            />
          </form>
        </Show>

        <div class="mt-6 flex flex-wrap items-center gap-2">
          <Show
            when={learning().canEdit}
            fallback={
              <p class="flex items-center gap-2 rounded-lg bg-raised px-3 py-2 text-sm text-ink-2 ring-1 ring-line">
                <Icon icon={Lock} class="text-ink-3" />
                {learning().scope === "group"
                  ? m.learning_group_read_only_role({
                      group: ownerOf(learning()),
                    })
                  : m.learning_read_only({ project: ownerOf(learning()) })}
              </p>
            }
          >
            {/* While editing, Save is the one primary action. */}
            <Show
              when={learning().state === "pending" && draft() === undefined}
            >
              <Button
                variant="primary"
                inactive={changing()}
                onClick={() => run("accept")}
              >
                <Icon icon={Check} />
                {m.action_accept()}
              </Button>
            </Show>
            <Show
              when={
                draft() === undefined &&
                (learning().state === "pending" ||
                  learning().state === "active")
              }
            >
              <Button
                variant={
                  learning().state === "pending" ? "secondary" : "danger"
                }
                inactive={changing()}
                onClick={() => run("disable")}
              >
                <Icon icon={learning().state === "pending" ? X : Ban} />
                {learning().state === "pending"
                  ? m.action_reject()
                  : m.action_disable()}
              </Button>
            </Show>
            <Show
              when={
                draft() === undefined &&
                (learning().state === "disabled" ||
                  learning().state === "expired")
              }
            >
              <Button
                variant="primary"
                inactive={changing()}
                onClick={() => run("enable")}
              >
                <Icon icon={Play} />
                {m.action_enable()}
              </Button>
            </Show>
            <Show
              when={learning().state !== "expired" && draft() === undefined}
            >
              <Button ref={(el) => (editButton = el)} onClick={startEdit}>
                <Icon icon={Pencil} />
                {m.action_edit()}
              </Button>
            </Show>
            <Show
              when={
                learning().scope === "project" && learning().state === "active"
              }
            >
              <PromoteMenu
                learning={learning()}
                changing={changing()}
                onPromoted={settle}
              />
            </Show>
            <Show when={changing() && draft() === undefined}>
              <span class="text-sm text-ink-3">{m.action_working()}</span>
            </Show>
          </Show>
        </div>
        <InlineError
          error={action.isError ? action.error : undefined}
          class="mt-3"
        />

        <p class="mt-4 max-w-3xl text-sm leading-6 text-ink-2">
          {consequence()}
        </p>
        <Show
          when={learning().state === "disabled" ? learning().resetId : null}
        >
          {(resetId) => (
            <ResetNote
              resetId={resetId()}
              project={ownerOf(learning())}
              canEdit={learning().canEdit}
              onRestored={(result) => {
                setRestored(result);
                settle();
              }}
            />
          )}
        </Show>
        {/* Outside the note: the Learning is active once its reset is restored. */}
        <Show when={restored()}>
          {(result) => (
            <p role="status" class="mt-4 max-w-3xl text-sm text-ink-2">
              {result().overCap > 0
                ? m.learning_restored(result())
                : m.learning_restored_all(result())}
            </p>
          )}
        </Show>

        <Show when={learning().origin}>
          {(origin) => (
            <section class="mt-8 max-w-3xl">
              <h2 class="text-xs font-medium text-ink-3">
                {m.learning_origin()}
              </h2>
              <a
                href={origin().changeRequestUrl}
                target="_blank"
                rel="noreferrer"
                class="group mt-2 flex items-start gap-3 rounded-xl bg-raised/60 p-4 ring-1 ring-line transition-colors hover:bg-raised hover:ring-line-strong"
              >
                <Icon
                  icon={GitPullRequest}
                  class="mt-0.5 size-4 shrink-0 text-ink-3"
                />
                <div class="min-w-0 flex-1">
                  <Show
                    when={origin().finding}
                    fallback={
                      <div class="text-sm font-medium text-ink">
                        {m.learning_origin_cr({
                          iid: origin().changeRequestIid,
                        })}
                      </div>
                    }
                  >
                    {(finding) => (
                      <>
                        <div class="flex flex-wrap items-center gap-2">
                          <SeverityBadge severity={finding().severity} />
                          <span class="text-sm font-medium text-ink">
                            {finding().title ?? m.source_finding()}
                          </span>
                        </div>
                        <div class="mt-1.5 flex min-w-0 flex-wrap gap-x-3 text-xs text-ink-2">
                          <span class="truncate font-mono">
                            {finding().path}:{finding().line}
                          </span>
                          <span>
                            {m.learning_origin_cr({
                              iid: origin().changeRequestIid,
                            })}
                          </span>
                        </div>
                      </>
                    )}
                  </Show>
                </div>
                <Icon
                  icon={ExternalLink}
                  class="size-3.5 shrink-0 text-ink-3 transition-colors group-hover:text-ink"
                />
              </a>
            </section>
          )}
        </Show>

        <dl class="mt-8 grid max-w-3xl grid-cols-1 gap-x-6 gap-y-4 border-t border-line pt-6 sm:grid-cols-2">
          <For each={meta()} keyed={(item) => item.label}>
            {(item) => (
              <div class="min-w-0">
                <dt class="text-xs font-medium text-ink-3">{item().label}</dt>
                <dd
                  class={cn(
                    "mt-1 truncate text-sm text-ink",
                    item().mono && "font-mono text-[13px]",
                  )}
                  title={item().value}
                >
                  {item().value}
                </dd>
              </div>
            )}
          </For>
        </dl>
      </div>
    </article>
  );
}

/** Moves an active Project Learning to a group above its Project. */
function PromoteMenu(props: {
  learning: Learning;
  changing: boolean;
  onPromoted: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  const promote = usePromoteLearning();
  return (
    <DropdownMenu open={open()} onOpenChange={setOpen} gutter={6}>
      <DropdownMenu.Trigger class={buttonVariants({ variant: "secondary" })}>
        <Icon icon={FolderUp} />
        {m.action_promote()}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={cn(menuContentClass, "min-w-64")}>
          <p class="px-2.5 pt-1.5 pb-2 text-xs text-ink-2">
            {m.action_promote_hint()}
          </p>
          <Show when={open()}>
            <Errored
              fallback={(error) => (
                <InlineError error={error()} class="px-2.5 pb-2" />
              )}
            >
              <Loading
                fallback={<Skeleton class="mx-2.5 mb-2 h-7 rounded-md" />}
              >
                <PromoteTargets
                  learning={props.learning}
                  changing={props.changing}
                  onPick={(groupPath) =>
                    promote.mutate({ id: props.learning.id, groupPath }).then(
                      () => {
                        announce(m.done_promote({ group: groupPath }));
                        props.onPromoted();
                      },
                      () => {},
                    )
                  }
                />
              </Loading>
            </Errored>
          </Show>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
      <InlineError
        error={promote.isError ? promote.error : undefined}
        class="basis-full"
      />
    </DropdownMenu>
  );
}

function PromoteTargets(props: {
  learning: Learning;
  changing: boolean;
  onPick: (groupPath: string) => void;
}) {
  // Group roles are read from the Forge, so only once the menu opens.
  const groups = useQuery(() => groupsQuery());
  const above = () =>
    groups.data.filter((g) => ownerOf(props.learning).startsWith(`${g.path}/`));
  return (
    <For
      each={above()}
      keyed={(group) => group.path}
      fallback={<p class="px-2.5 pb-2 text-ink-3">{m.learning_no_groups()}</p>}
    >
      {(group) => (
        <DropdownMenu.Item
          disabled={!group().canEdit || props.changing}
          onSelect={() => props.onPick(group().path)}
          class={cn(menuItemClass, "font-mono text-[13px]")}
        >
          <Icon icon={Users} class="text-ink-3" />
          <span class="flex-1 truncate">{group().path}</span>
          <Show when={!group().canEdit}>
            <Icon icon={Lock} class="size-3.5 text-ink-3" />
          </Show>
        </DropdownMenu.Item>
      )}
    </For>
  );
}

/** A Learning disabled by a reset, which a Maintainer can undo. */
function ResetNote(props: {
  resetId: number;
  project: string;
  canEdit: boolean;
  onRestored: (result: { restored: number; overCap: number }) => void;
}) {
  const restore = useRestoreReset();
  const learnings = useQuery(() => learningsQuery());
  const isChanging = useIsChanging();
  const changing = () =>
    learnings.data.some((l) => l.resetId === props.resetId && isChanging(l));
  return (
    <div class="mt-4 max-w-3xl rounded-xl bg-raised/60 p-4 text-sm ring-1 ring-line">
      <p class="flex items-start gap-2 text-ink-2">
        <Icon icon={RotateCcw} class="mt-0.5 shrink-0 text-ink-3" />
        {m.learning_reset({ id: props.resetId, project: props.project })}
      </p>
      <Show when={props.canEdit}>
        <Button
          size="sm"
          class="mt-3"
          inactive={changing()}
          onClick={() =>
            restore
              .mutate({ resetId: props.resetId })
              .then(props.onRestored, () => {})
          }
        >
          {restore.isPending ? m.action_working() : m.action_restore_reset()}
        </Button>
      </Show>
      <InlineError
        error={restore.isError ? restore.error : undefined}
        class="mt-2"
      />
    </div>
  );
}
