import { Tooltip } from "@kobalte/core/tooltip";
import type { JSX } from "@solidjs/web";
import { createLink } from "@tanstack/solid-router";
import { ArrowRight, ChevronLeft, Eye, EyeOff } from "lucide";
import { omit, type ParentProps, Show } from "solid-js";
import { cn } from "../lib/cn.ts";
import { usePageTitle } from "../lib/page-title.ts";
import type { Range } from "../lib/range.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { Button } from "./ui/button.tsx";
import { Segmented } from "./ui/segmented.tsx";
import { tooltipClass } from "./ui/tooltip.ts";

/** Page width: fluid up to 1600px with gutters that grow with the screen. */
export function Page(props: ParentProps<{ class?: string }>) {
  return (
    <div
      class={cn(
        "mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8",
        props.class,
      )}
    >
      {props.children}
    </div>
  );
}

/**
 * The heading of every page: an optional way back, the title with a badge
 * beside it, a subtitle, and the page's actions level with the title.
 */
export function PageHeader(
  props: ParentProps<{
    /** Names the browser tab, and is the heading unless `heading` says more. */
    title: string;
    heading?: JSX.Element;
    subtitle?: JSX.Element;
    back?: JSX.Element;
    badge?: JSX.Element;
  }>,
) {
  usePageTitle(() => props.title);
  return (
    <header class="pb-6">
      <Show when={props.back}>
        <div class="mb-2 min-w-0">{props.back}</div>
      </Show>
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div class="min-w-0">
          <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 class="min-w-0 text-2xl leading-8 font-semibold tracking-tight break-words text-ink sm:text-[28px] sm:leading-9">
              {props.heading ?? props.title}
            </h1>
            {props.badge}
          </div>
          <Show when={props.subtitle}>
            <p class="mt-1 text-sm text-ink-2">{props.subtitle}</p>
          </Show>
        </div>
        <Show when={props.children}>
          <div class="flex shrink-0 flex-wrap items-center gap-2 sm:min-h-9">
            {props.children}
          </div>
        </Show>
      </div>
    </header>
  );
}

function BackAnchor(props: JSX.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const rest = omit(props, "class", "children");
  return (
    <a
      {...rest}
      class={cn(
        "-ml-1 inline-flex max-w-full items-center gap-1 rounded-md px-1 text-[13px] font-medium text-ink-2 hover:text-ink",
        props.class,
      )}
    >
      <Icon icon={ChevronLeft} class="size-3.5 shrink-0" />
      <span class="truncate">{props.children}</span>
    </a>
  );
}

/** The link back to the page a detail page belongs to. */
export const BackLink = createLink(BackAnchor);

function ArrowAnchor(props: JSX.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const rest = omit(props, "class", "children");
  return (
    <a
      {...rest}
      class={cn(
        "flex items-center gap-1 rounded-md text-[13px] font-medium text-accent-ink hover:underline",
        props.class,
      )}
    >
      {props.children}
      <Icon icon={ArrowRight} class="size-3.5" />
    </a>
  );
}

/** A card's link to the page with all of what it shows. */
export const ArrowLink = createLink(ArrowAnchor);

/**
 * A page's filters: the range on the left, the rest on the right; on phones
 * the range spans the width and the rest sit two to a row, a last single one
 * filling it.
 */
export function FilterBar(props: {
  range?: JSX.Element;
  /** Classes of the range's cell, such as hiding it where it shows elsewhere. */
  rangeClass?: string;
  children?: JSX.Element;
  class?: string;
}) {
  return (
    <div
      class={cn(
        "mb-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between",
        props.class,
      )}
    >
      <Show when={props.range}>
        <div class={cn("min-w-0", props.rangeClass)}>{props.range}</div>
      </Show>
      <Show when={props.children}>
        <div class="flex flex-wrap items-center gap-2 max-sm:[&>*]:grow max-sm:[&>*]:basis-[calc(50%-0.25rem)] sm:gap-3 [&>*]:min-w-0">
          {props.children}
        </div>
      </Show>
    </div>
  );
}

/** The range of days a page covers. */
export function RangeFilter(props: {
  value: Range;
  onChange: (range: Range) => void;
}) {
  return (
    <Segmented
      label={m.range_label()}
      value={props.value}
      onChange={props.onChange}
      options={[
        { value: "7", label: m.range_7() },
        { value: "30", label: m.range_30() },
        { value: "90", label: m.range_90() },
        { value: "month", label: m.range_month() },
      ]}
      class="max-sm:flex max-sm:w-full max-sm:[&>*]:flex-auto"
    />
  );
}

/** A button that stays pressed while its filter is on. */
export const toggleClass =
  "aria-pressed:bg-accent-soft aria-pressed:text-accent-ink aria-pressed:ring-accent";

/** Shows the Runs that skipped silently too, which every list hides by default. */
export function SilentSkipsToggle(props: {
  value: boolean;
  onChange: (silent: boolean) => void;
}) {
  return (
    <Tooltip placement="bottom" gutter={6} openDelay={250}>
      <Tooltip.Trigger
        as={Button}
        variant="secondary"
        aria-pressed={props.value ? "true" : "false"}
        class={toggleClass}
        onClick={() => props.onChange(!props.value)}
      >
        <Icon icon={props.value ? Eye : EyeOff} class="size-3.5" />
        {m.silent_skips()}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          class={cn(tooltipClass, "max-w-72 px-3 py-2 leading-5")}
        >
          {m.silent_skips_hint()}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip>
  );
}
