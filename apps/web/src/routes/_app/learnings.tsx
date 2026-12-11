import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import {
  Ban,
  Check,
  CircleAlert,
  Clock,
  ExternalLink,
  FolderUp,
  GitPullRequest,
  Lock,
  NotebookPen,
  Pencil,
  Play,
  RotateCcw,
  SearchX,
  Users,
  X,
} from "lucide";
import {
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
import { useProjectFilter } from "../../components/project-filter.tsx";
import { ProjectPath } from "../../components/project-path.tsx";
import { RuleField, ruleReady } from "../../components/rule-field.tsx";
import { SeverityBadge } from "../../components/run-state.tsx";
import { EmptyState, ErrorCard } from "../../components/states.tsx";
import { Badge } from "../../components/ui/badge.tsx";
import { Button, buttonVariants } from "../../components/ui/button.tsx";
import { Card } from "../../components/ui/card.tsx";
import { menuContentClass, menuItemClass } from "../../components/ui/menu.tsx";
import { SearchInput } from "../../components/ui/search-input.tsx";
import { Select } from "../../components/ui/select.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  groupsQuery,
  type Learning,
  type LearningState,
  learningsQuery,
  type Project,
} from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { dateTime, relative } from "../../lib/format.ts";
import {
  useEditLearning,
  useLearningAction,
  usePromoteLearning,
  useRestoreReset,
} from "../../lib/learning-actions.ts";
import { ownerOf, scopeLearnings } from "../../lib/learning-scope.ts";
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
  new Date(Date.parse(created) + pendingDays * 86_400_000).toISOString();

function LearningsPage() {
  const retry = useRetry();
  const learnings = useQuery(() => learningsQuery());
  // Only the Project filter and New Learning need these: they never hold the page.
  const projects = useProjectFilter(() => undefined);
  const header = <LearningsHeader projects={projects.projects()} />;
  return (
    <Page class="lg:flex lg:h-dvh lg:flex-col lg:pb-6">
      <Errored
        fallback={(error, reset) => (
          <>
            {header}
            <ErrorCard error={error()} retry={() => retry(reset)} />
          </>
        )}
      >
        <Loading
          fallback={
            <>
              {header}
              <div class="grid gap-4 lg:grid-cols-[26rem_1fr]">
                <Skeleton class="h-[60dvh] rounded-card" />
                <Skeleton class="h-[60dvh] rounded-card max-lg:hidden" />
              </div>
            </>
          }
        >
          <Body all={learnings.data} projects={projects.projects()} />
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

function Body(props: { all: Learning[]; projects: Project[] }) {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  /** The Project filter; one the user can no longer see filters nothing. */
  const project = createMemo(() =>
    props.projects.find((p) => p.id === search().project),
  );
  const scoped = createMemo(() =>
    scopeLearnings(props.all, props.projects, {
      project: search().project,
      q: search().q,
    }),
  );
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
  const filtered = () => Boolean(search().q || project());
  const visible = createMemo(() =>
    scoped().filter(
      (l) => search().state === "all" || l.state === search().state,
    ),
  );
  const selected = createMemo(() =>
    props.all.find((l) => l.id === search().id),
  );

  const select = (id: number | undefined) =>
    navigate({ search: (prev) => ({ ...prev, id }) });
  let list: HTMLUListElement | undefined;
  const move = (step: number) => {
    const items = visible();
    const index = items.findIndex((l) => l.id === search().id);
    const next = items[Math.min(items.length - 1, Math.max(0, index + step))];
    if (!next) return;
    select(next.id);
    list?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
  };

  return (
    <>
      <div class={{ "max-lg:hidden": selected() !== undefined }}>
        <LearningsHeader projects={props.projects} />
      </div>
      {/* Phones show the list or one Learning; from it, back as elsewhere. */}
      <Show when={selected()}>
        <div class="mb-2 lg:hidden">
          <BackLink
            from="/learnings"
            to="/learnings"
            search={(prev) => ({ ...prev, id: undefined })}
          >
            {m.learnings_back()}
          </BackLink>
        </div>
      </Show>
      <div class="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(22rem,28rem)_1fr] lg:gap-6">
        {/* List */}
        <Card
          class={cn("flex min-h-0 flex-col overflow-hidden", {
            "max-lg:hidden": selected() !== undefined,
          })}
        >
          <div class="grid gap-3 border-b border-line p-3">
            <div class="flex gap-2">
              <SearchInput
                label={m.learnings_search()}
                value={search().q ?? ""}
                onInput={(value) =>
                  navigate({
                    search: (prev) => ({ ...prev, q: value || undefined }),
                    replace: true,
                  })
                }
                class="min-w-0 flex-1"
              />
              <Select
                label={m.col_project()}
                value={String(project()?.id ?? "all")}
                onChange={(value) =>
                  navigate({
                    search: (prev) => ({
                      ...prev,
                      project: value === "all" ? undefined : Number(value),
                    }),
                  })
                }
                options={[
                  { value: "all", label: m.all_projects() },
                  ...props.projects.map((p) => ({
                    value: String(p.id),
                    label: p.path,
                    mono: true,
                  })),
                ]}
                class="w-40 shrink-0"
              />
            </div>
            <div
              role="tablist"
              aria-label={m.learnings_title()}
              class="scrollbar-none -mx-3 flex gap-1 overflow-x-auto px-3 max-sm:pr-10 max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]"
            >
              <For each={filters}>
                {(filter) => (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={search().state === filter ? "true" : "false"}
                    onClick={() =>
                      navigate({
                        search: (prev) => ({ ...prev, state: filter }),
                      })
                    }
                    class={[
                      "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors",
                      search().state === filter
                        ? "bg-accent-soft text-accent-ink"
                        : "text-ink-2 hover:bg-raised hover:text-ink",
                    ]}
                  >
                    {filterLabel[filter]()}
                    <span class="tabular text-xs opacity-70">
                      {counts()[filter]}
                    </span>
                  </button>
                )}
              </For>
            </div>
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
                  <EmptyState
                    icon={filtered() ? SearchX : NotebookPen}
                    title={
                      filtered()
                        ? search().q && !project()
                          ? m.learnings_none_search({ q: search().q ?? "" })
                          : m.learnings_none()
                        : search().state === "pending"
                          ? m.pending_none()
                          : m.learnings_state_none()
                    }
                  >
                    <Show when={filtered()}>
                      <Button
                        size="sm"
                        class="mt-4"
                        onClick={() =>
                          navigate({
                            search: (prev) => ({
                              ...prev,
                              q: undefined,
                              project: undefined,
                            }),
                          })
                        }
                      >
                        {m.filters_clear()}
                      </Button>
                    </Show>
                    <Show
                      when={
                        !filtered() &&
                        search().state !== "all" &&
                        counts().all > 0
                      }
                    >
                      <Button
                        size="sm"
                        variant="secondary"
                        class="mt-4"
                        onClick={() =>
                          navigate({
                            search: (prev) => ({ ...prev, state: "all" }),
                          })
                        }
                      >
                        {m.learnings_show_all({ count: counts().all })}
                      </Button>
                    </Show>
                  </EmptyState>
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

        {/* Detail */}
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
            {(learning) => <Detail learning={learning()} />}
          </Show>
        </Card>
      </div>
    </>
  );
}

function Detail(props: { learning: Learning }) {
  const action = useLearningAction();
  const edit = useEditLearning();
  const learning = () => props.learning;
  // The last restore, for the Learning it was started from.
  const [restored, setRestored] = createSignal<{
    learningId: number;
    restored: number;
    overCap: number;
  }>();
  // The rule being edited; a new selection ends the edit.
  const [draft, setDraft] = createSignal<string | undefined>(() => {
    void learning().id;
    return undefined;
  });
  // Each Edit or Cancel starts a new session.
  let session = 0;
  const startEdit = () => {
    session++;
    setDraft(learning().text);
  };
  const cancelEdit = () => {
    session++;
    setDraft(undefined);
  };
  const save = () => {
    const text = draft();
    if (text === undefined || !ruleReady(text) || edit.isPending) return;
    // Only the session that saved closes; a later one keeps its draft.
    const saving = session;
    edit.mutate({ id: learning().id, text }).then(
      () => saving === session && setDraft(undefined),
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
  const run = (kind: "accept" | "disable" | "enable") =>
    action.mutate({ id: learning().id, action: kind });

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
                disabled={!ruleReady(draft() ?? "") || edit.isPending}
              >
                <Icon icon={Check} />
                {edit.isPending ? m.action_working() : m.action_save()}
              </Button>
              <Button onClick={cancelEdit}>{m.action_cancel()}</Button>
            </div>
            <Show when={edit.isError && edit.error}>
              {(error) => (
                <p
                  role="alert"
                  class="mt-3 flex items-center gap-2 text-sm text-critical-ink"
                >
                  <Icon icon={CircleAlert} />
                  {error().message}
                </p>
              )}
            </Show>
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
                disabled={action.isPending}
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
                disabled={action.isPending}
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
                disabled={action.isPending}
                onClick={() => run("enable")}
              >
                <Icon icon={Play} />
                {m.action_enable()}
              </Button>
            </Show>
            <Show
              when={learning().state !== "expired" && draft() === undefined}
            >
              <Button onClick={startEdit}>
                <Icon icon={Pencil} />
                {m.action_edit()}
              </Button>
            </Show>
            <Show
              when={
                learning().scope === "project" && learning().state === "active"
              }
            >
              <PromoteMenu learning={learning()} />
            </Show>
            <Show when={action.isPending}>
              <span class="text-sm text-ink-3">{m.action_working()}</span>
            </Show>
          </Show>
        </div>
        <Show when={action.isError && action.error}>
          {(error) => (
            <p
              role="alert"
              class="mt-3 flex items-center gap-2 text-sm text-critical-ink"
            >
              <Icon icon={CircleAlert} />
              {error().message}
            </p>
          )}
        </Show>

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
              onRestored={(result) =>
                setRestored({ learningId: learning().id, ...result })
              }
            />
          )}
        </Show>
        {/* Outside the note: the Learning is active once its reset is restored. */}
        <Show
          when={
            restored()?.learningId === learning().id ? restored() : undefined
          }
        >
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
function PromoteMenu(props: { learning: Learning }) {
  const [open, setOpen] = createSignal(false);
  const promote = usePromoteLearning();
  return (
    <DropdownMenu open={open()} onOpenChange={setOpen} gutter={6}>
      <DropdownMenu.Trigger class={buttonVariants({ variant: "secondary" })}>
        <Icon icon={FolderUp} />
        {promote.isPending ? m.action_working() : m.action_promote()}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={cn(menuContentClass, "min-w-64")}>
          <p class="px-2.5 pt-1.5 pb-2 text-xs text-ink-2">
            {m.action_promote_hint()}
          </p>
          <Show when={open()}>
            <Loading fallback={<Skeleton class="mx-2.5 mb-2 h-7 rounded-md" />}>
              <PromoteTargets
                learning={props.learning}
                onPick={(groupPath) =>
                  promote.mutate({ id: props.learning.id, groupPath })
                }
              />
            </Loading>
          </Show>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
      <Show when={promote.isError && promote.error}>
        {(error) => (
          <p
            role="alert"
            class="flex basis-full items-center gap-2 text-sm text-critical-ink"
          >
            <Icon icon={CircleAlert} />
            {error().message}
          </p>
        )}
      </Show>
    </DropdownMenu>
  );
}

function PromoteTargets(props: {
  learning: Learning;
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
          disabled={!group().canEdit}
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
          disabled={restore.isPending}
          onClick={() =>
            restore.mutate(props.resetId).then(props.onRestored, () => {})
          }
        >
          {restore.isPending ? m.action_working() : m.action_restore_reset()}
        </Button>
      </Show>
      <Show when={restore.isError && restore.error}>
        {(error) => (
          <p role="alert" class="mt-2 text-critical-ink">
            {error().message}
          </p>
        )}
      </Show>
    </div>
  );
}
