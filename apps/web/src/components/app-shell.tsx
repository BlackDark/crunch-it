import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { Tooltip } from "@kobalte/core/tooltip";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/solid-query";
import {
  Link,
  useLocation,
  useNavigate,
  useRouterState,
} from "@tanstack/solid-router";
import {
  ChartColumn,
  Check,
  GitPullRequest,
  type IconNode,
  LayoutDashboard,
  ListOrdered,
  LogOut,
  Monitor,
  Moon,
  NotebookPen,
  ShieldCheck,
  Sun,
  Tag,
  Wallet,
} from "lucide";
import {
  createEffect,
  createSignal,
  For,
  type ParentProps,
  Show,
} from "solid-js";
import { announce, announcement } from "../lib/announce.ts";
import { meQuery, overviewQuery, signOut } from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import { setTheme, type ThemeChoice, themeChoice } from "../lib/theme.ts";
import { m } from "../paraglide/messages.js";
import { BrandMark } from "./brand-mark.tsx";
import { Icon } from "./icon.tsx";
import { menuContentClass, menuItemClass } from "./ui/menu.tsx";
import { tooltipClass } from "./ui/tooltip.ts";

type NavItem = {
  to: "/" | "/usage" | "/budgets" | "/change-requests" | "/runs" | "/learnings";
  label: () => string;
  /** For the phone tabs, where the full label would wrap. */
  short?: () => string;
  icon: IconNode;
  badge?: () => number | undefined;
};

function Logo(props: { compact?: boolean }) {
  return (
    <div class="flex items-center gap-2.5">
      <BrandMark class="size-8" />
      <Show when={!props.compact}>
        <span class="text-[15px] font-semibold tracking-tight">
          {m.app_name()}
        </span>
      </Show>
    </div>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function Avatar(props: { name: string; image: string | null; class?: string }) {
  return (
    <Show
      when={props.image}
      fallback={
        <span
          aria-hidden="true"
          class={[
            "grid size-8 shrink-0 place-items-center rounded-full bg-raised text-xs font-semibold text-ink-2 ring-1 ring-line",
            props.class,
          ]}
        >
          {initials(props.name)}
        </span>
      }
    >
      {(src) => (
        <img
          src={src()}
          alt=""
          class={[
            "size-8 rounded-full object-cover ring-1 ring-line",
            props.class,
          ]}
        />
      )}
    </Show>
  );
}

const releaseUrl = (version: string) =>
  `https://github.com/BlackDark/crunch-it/releases/tag/v${version}`;

/** The running version, linking to its release; phones have it in the menu. */
function VersionLink() {
  const me = useQuery(() => meQuery());
  return (
    <a
      href={releaseUrl(me.data.version)}
      target="_blank"
      rel="noreferrer"
      aria-label={m.version_release({ version: me.data.version })}
      class="mt-1 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-ink-3 transition-colors hover:bg-raised hover:text-ink max-xl:justify-center max-xl:px-0 max-xl:text-[11px]"
    >
      <Icon icon={Tag} class="size-3.5 max-xl:hidden" />
      <span class="tabular">
        {m.version_label({ version: me.data.version })}
      </span>
    </a>
  );
}

const themeChoices: {
  value: ThemeChoice;
  label: () => string;
  icon: IconNode;
}[] = [
  { value: "system", label: m.menu_theme_system, icon: Monitor },
  { value: "dark", label: m.menu_theme_dark, icon: Moon },
  { value: "light", label: m.menu_theme_light, icon: Sun },
];

function UserMenu(props: {
  placement: "top-start" | "bottom-end";
  compact?: boolean;
  /** Lists the version, where no sidebar shows it. */
  version?: boolean;
}) {
  const me = useQuery(() => meQuery());
  const client = useQueryClient();
  const navigate = useNavigate();
  const [signOutFailed, setSignOutFailed] = createSignal(false);
  const leave = async () => {
    setSignOutFailed(false);
    try {
      await signOut();
    } catch {
      setSignOutFailed(true);
      return;
    }
    client.clear();
    await navigate({ to: "/sign-in" });
  };
  return (
    <DropdownMenu placement={props.placement} gutter={8}>
      <DropdownMenu.Trigger
        class={[
          "flex w-full items-center gap-3 rounded-lg text-left transition-colors hover:bg-raised",
          props.compact ? "justify-center p-1" : "p-2",
        ]}
      >
        <Avatar name={me.data.name} image={me.data.image} />
        <Show
          when={!props.compact}
          fallback={<span class="sr-only">{me.data.name}</span>}
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">
              {me.data.name}
            </span>
            <span class="block truncate text-xs text-ink-2">
              @{me.data.username}
            </span>
          </span>
        </Show>
        <span class="sr-only">{m.menu_account()}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContentClass}>
          <div class="px-2.5 py-2">
            <div class="font-medium">{me.data.name}</div>
            <div class="truncate text-xs text-ink-2">
              {new URL(me.data.forge).host}
            </div>
            <Show when={me.data.admin}>
              <div class="mt-1.5 flex items-center gap-1.5 text-xs text-accent-ink">
                <Icon icon={ShieldCheck} class="size-3.5" />
                {m.menu_admin()}
              </div>
            </Show>
          </div>
          <DropdownMenu.Separator class="my-1 border-line" />
          <DropdownMenu.Group>
            <DropdownMenu.GroupLabel class="px-2.5 pt-1.5 pb-1 text-xs font-medium text-ink-3">
              {m.menu_theme()}
            </DropdownMenu.GroupLabel>
            <DropdownMenu.RadioGroup
              value={themeChoice()}
              onChange={(value) => setTheme(value as ThemeChoice)}
            >
              <For each={themeChoices}>
                {(option) => (
                  <DropdownMenu.RadioItem
                    value={option.value}
                    closeOnSelect={false}
                    class={menuItemClass}
                  >
                    <Icon icon={option.icon} class="text-ink-2" />
                    <span class="flex-1">{option.label()}</span>
                    <DropdownMenu.ItemIndicator>
                      <Icon icon={Check} class="size-3.5 text-accent-ink" />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Group>
          <DropdownMenu.Separator class="my-1 border-line" />
          <Show when={props.version}>
            <DropdownMenu.Item
              as="a"
              href={releaseUrl(me.data.version)}
              target="_blank"
              rel="noreferrer"
              aria-label={m.version_release({ version: me.data.version })}
              class={menuItemClass}
            >
              <Icon icon={Tag} class="text-ink-2" />
              {m.version_label({ version: me.data.version })}
            </DropdownMenu.Item>
          </Show>
          <DropdownMenu.Item
            class={menuItemClass}
            closeOnSelect={false}
            onSelect={leave}
          >
            <Icon icon={LogOut} class="text-ink-2" />
            {m.menu_sign_out()}
          </DropdownMenu.Item>
          <Show when={signOutFailed()}>
            <p role="alert" class="px-2.5 pb-2 text-xs text-critical-ink">
              {m.menu_sign_out_failed()}
            </p>
          </Show>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

const linkBase =
  "group relative flex items-center gap-3 rounded-lg text-sm font-medium text-ink-2 transition-colors hover:bg-raised hover:text-ink";
const linkActive =
  "bg-raised text-ink before:absolute before:top-2.5 before:bottom-2.5 before:-left-3 before:w-[3px] before:rounded-r-full before:bg-accent";

/**
 * A thin bar along the top while the router changes page or a page reads
 * its first data; it waits a moment so quick changes stay calm.
 */
function NavigationProgress() {
  const routing = useRouterState({
    select: (state) => state.status === "pending",
  });
  const loading = useIsFetching(() => ({
    predicate: (query) => query.state.data === undefined,
  }));
  const busy = () => routing() || loading() > 0;
  const [shown, setShown] = createSignal(false);
  createEffect(busy, (now) => {
    if (!now) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(timer);
  });
  return (
    <div
      aria-hidden="true"
      class={[
        "pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden transition-opacity duration-200",
        shown() ? "opacity-100" : "opacity-0",
      ]}
    >
      <Show when={shown()}>
        <div class="h-full w-1/3 animate-[progress_1.1s_ease-in-out_infinite] bg-accent motion-reduce:w-full motion-reduce:animate-none" />
      </Show>
    </div>
  );
}

function CountBadge(props: { value: number | undefined; class?: string }) {
  return (
    <Show when={(props.value ?? 0) > 0}>
      <span
        class={cn(
          "min-w-5 rounded-full bg-accent-fill px-1.5 text-center text-[11px] leading-5 font-semibold text-white tabular",
          props.class,
        )}
      >
        {props.value}
      </span>
    </Show>
  );
}

/**
 * The frame of every signed-in page: a labelled sidebar from 1280px, an icon
 * rail from 768px, and a top bar with bottom tabs on phones.
 */
export function AppShell(props: ParentProps) {
  const overview = useQuery(() => ({
    ...overviewQuery(),
    throwOnError: false,
  }));
  const pending = () =>
    overview.isSuccess ? overview.data.pendingLearnings : undefined;
  const location = useLocation();
  // What an action did is no news on the next page.
  createEffect(
    () => location().pathname,
    () => announce(""),
  );
  // A Project's page is reached from many pages and belongs to none.
  const active = (to: NavItem["to"]) =>
    to === "/"
      ? location().pathname === "/"
      : location().pathname.startsWith(to);
  const nav: NavItem[] = [
    { to: "/", label: m.nav_overview, icon: LayoutDashboard },
    { to: "/usage", label: m.nav_usage, icon: ChartColumn },
    {
      to: "/budgets",
      label: m.nav_budgets,
      short: m.nav_budgets_short,
      icon: Wallet,
    },
    {
      to: "/change-requests",
      label: m.nav_changes,
      short: m.nav_changes_short,
      icon: GitPullRequest,
    },
    { to: "/runs", label: m.nav_runs, icon: ListOrdered },
    {
      to: "/learnings",
      label: m.nav_learnings,
      icon: NotebookPen,
      badge: pending,
    },
  ];

  return (
    <div class="min-h-dvh md:flex">
      <a
        href="#main"
        class="sr-only z-50 rounded-lg bg-surface px-3 py-2 text-sm font-medium text-ink shadow-lg ring-1 ring-line-strong focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        {m.skip_to_content()}
      </a>
      <NavigationProgress />
      <aside class="hidden shrink-0 border-r border-line bg-surface md:block md:w-[72px] xl:w-60">
        <div class="sticky top-0 flex h-dvh flex-col">
          <div class="flex h-16 items-center px-5 xl:px-5 max-xl:justify-center max-xl:px-0">
            <span class="xl:hidden">
              <Logo compact />
            </span>
            <span class="max-xl:hidden">
              <Logo />
            </span>
          </div>
          <nav
            aria-label={m.nav_main()}
            class="flex flex-1 flex-col gap-1 px-3 pt-2"
          >
            <For each={nav}>
              {(item) => (
                <Tooltip placement="right" gutter={10} openDelay={250}>
                  <Tooltip.Trigger
                    as={Link}
                    to={item.to}
                    aria-current={active(item.to) ? "page" : undefined}
                    class={cn(
                      linkBase,
                      "h-10 px-3 max-xl:justify-center max-xl:px-0",
                      active(item.to) && linkActive,
                    )}
                  >
                    <Icon icon={item.icon} class="size-[18px]" />
                    <span class="max-xl:sr-only">{item.label()}</span>
                    <CountBadge
                      value={item.badge?.()}
                      class="ml-auto max-xl:absolute max-xl:-top-0.5 max-xl:-right-0.5 max-xl:ml-0 max-xl:min-w-4 max-xl:px-1 max-xl:text-[10px] max-xl:leading-4"
                    />
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Content
                      class={cn(
                        tooltipClass,
                        "px-2 py-1 font-medium xl:hidden",
                      )}
                    >
                      {item.label()}
                    </Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip>
              )}
            </For>
          </nav>
          <div class="border-t border-line p-3">
            <span class="xl:hidden">
              <UserMenu placement="top-start" compact />
            </span>
            <span class="max-xl:hidden">
              <UserMenu placement="top-start" />
            </span>
            <VersionLink />
          </div>
        </div>
      </aside>

      <header class="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-page px-4 md:hidden">
        <Logo />
        <div class="w-10">
          <UserMenu placement="bottom-end" compact version />
        </div>
      </header>

      <main
        id="main"
        tabindex="-1"
        class="min-w-0 flex-1 pb-24 outline-none md:pb-0"
      >
        {props.children}
      </main>
      <p role="status" class="sr-only">
        {/* Keyed, so the same words are read out again. */}
        <Show when={announcement()} keyed>
          {(latest) => <span>{latest.text}</span>}
        </Show>
      </p>

      <nav
        aria-label={m.nav_main()}
        class="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <For each={nav}>
          {(item) => (
            <Link
              to={item.to}
              aria-current={active(item.to) ? "page" : undefined}
              // A string: the router joins an array's classes with commas.
              class={cn(
                "relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium",
                active(item.to) ? "text-accent-ink" : "text-ink-2",
              )}
            >
              <span class="relative">
                <Icon icon={item.icon} class="size-[22px]" />
                <CountBadge
                  value={item.badge?.()}
                  class="absolute -top-1.5 -right-3 min-w-4 px-1 text-[10px] leading-4"
                />
              </span>
              {(item.short ?? item.label)()}
            </Link>
          )}
        </For>
      </nav>
    </div>
  );
}
