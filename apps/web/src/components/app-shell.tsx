import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { Tooltip } from "@kobalte/core/tooltip";
import { useQuery, useQueryClient } from "@tanstack/solid-query";
import { Link, useLocation, useNavigate } from "@tanstack/solid-router";
import {
  ChartColumn,
  type IconNode,
  LayoutDashboard,
  LogOut,
  Moon,
  NotebookPen,
  ShieldCheck,
  Sun,
} from "lucide";
import { createSignal, For, type ParentProps, Show } from "solid-js";
import { meQuery, overviewQuery, signOut } from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import { setTheme, theme } from "../lib/theme.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";

type NavItem = {
  to: "/" | "/usage" | "/learnings";
  label: () => string;
  icon: IconNode;
  badge?: () => number | undefined;
};

function Logo(props: { compact?: boolean }) {
  return (
    <div class="flex items-center gap-2.5">
      <div class="grid size-8 place-items-center rounded-lg bg-accent text-white shadow-sm">
        <svg
          viewBox="0 0 24 24"
          class="size-[18px]"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="M16.5 7.5a6 6 0 1 0 0 9" />
          <path d="M13 12h6" />
        </svg>
      </div>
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
          class={[
            "grid size-8 place-items-center rounded-full bg-raised text-xs font-semibold text-ink-2 ring-1 ring-line",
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

function UserMenu(props: {
  placement: "top-start" | "bottom-end";
  compact?: boolean;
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
        aria-label={m.menu_account()}
      >
        <Avatar name={me.data.name} image={me.data.image} />
        <Show when={!props.compact}>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">
              {me.data.name}
            </span>
            <span class="block truncate text-xs text-ink-2">
              @{me.data.username}
            </span>
          </span>
        </Show>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="z-50 min-w-56 rounded-xl bg-surface p-1.5 text-sm shadow-xl ring-1 ring-line-strong outline-none">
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
          <DropdownMenu.Item
            class="flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-2 outline-none data-[highlighted]:bg-raised"
            onSelect={() => setTheme(theme() === "dark" ? "light" : "dark")}
          >
            <Icon icon={theme() === "dark" ? Sun : Moon} class="text-ink-2" />
            {theme() === "dark" ? m.menu_theme_light() : m.menu_theme_dark()}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            class="flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-2 outline-none data-[highlighted]:bg-raised"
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

function CountBadge(props: { value: number | undefined; class?: string }) {
  return (
    <Show when={(props.value ?? 0) > 0}>
      <span
        class={[
          "min-w-5 rounded-full bg-accent px-1.5 text-center text-[11px] leading-5 font-semibold text-white tabular",
          props.class,
        ]}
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
  const active = (to: NavItem["to"]) =>
    to === "/"
      ? location().pathname === "/"
      : location().pathname.startsWith(to);
  const nav: NavItem[] = [
    { to: "/", label: m.nav_overview, icon: LayoutDashboard },
    { to: "/usage", label: m.nav_usage, icon: ChartColumn },
    {
      to: "/learnings",
      label: m.nav_learnings,
      icon: NotebookPen,
      badge: pending,
    },
  ];

  return (
    <div class="min-h-dvh md:flex">
      {/* Sidebar (xl) and rail (md–xl) */}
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
                    <Tooltip.Content class="z-50 rounded-md bg-ink px-2 py-1 text-xs font-medium text-page shadow-lg xl:hidden">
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
          </div>
        </div>
      </aside>

      {/* Phone top bar */}
      <header class="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-page px-4 md:hidden">
        <Logo />
        <div class="w-10">
          <UserMenu placement="bottom-end" compact />
        </div>
      </header>

      <main class="min-w-0 flex-1 pb-24 md:pb-0">{props.children}</main>

      {/* Phone bottom tabs */}
      <nav
        aria-label={m.nav_main()}
        class="fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <For each={nav}>
          {(item) => (
            <Link
              to={item.to}
              aria-current={active(item.to) ? "page" : undefined}
              class={[
                "relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium",
                active(item.to) ? "text-accent-ink" : "text-ink-2",
              ]}
            >
              <span class="relative">
                <Icon icon={item.icon} class="size-[22px]" />
                <CountBadge
                  value={item.badge?.()}
                  class="absolute -top-1.5 -right-3 min-w-4 px-1 text-[10px] leading-4"
                />
              </span>
              {item.label()}
            </Link>
          )}
        </For>
      </nav>
    </div>
  );
}

/** The heading row of a page, with room for its controls on the right. */
export function PageHeader(
  props: ParentProps<{ title: string; subtitle?: string }>,
) {
  return (
    <div class="flex flex-col gap-4 pb-6 sm:flex-row sm:items-end sm:justify-between">
      <div class="min-w-0">
        <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">
          {props.title}
        </h1>
        <Show when={props.subtitle}>
          <p class="mt-1 text-sm text-ink-2 max-sm:line-clamp-1">
            {props.subtitle}
          </p>
        </Show>
      </div>
      <Show when={props.children}>
        <div class="flex flex-wrap items-center gap-2">{props.children}</div>
      </Show>
    </div>
  );
}

/** Page width: fluid up to 1600px with gutters that grow with the screen. */
export function Page(props: ParentProps<{ class?: string }>) {
  return (
    <div
      class={[
        "mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8",
        props.class,
      ]}
    >
      {props.children}
    </div>
  );
}
