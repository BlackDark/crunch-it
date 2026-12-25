import type { JSX } from "@solidjs/web";
import { Errored, For, Loading, type ParentProps, Show } from "solid-js";
import { cn } from "../lib/cn.ts";
import { usePageTitle } from "../lib/page-title.ts";
import { useRetry } from "../lib/retry.ts";
import { Page } from "./page.tsx";
import { ErrorCard, isNotFound, NotFoundCard } from "./states.tsx";
import { Card } from "./ui/card.tsx";
import { Skeleton } from "./ui/skeleton.tsx";

/** Names a detail page whose own heading has not been read. */
function UnreadHeading(props: { title: string }) {
  usePageTitle(() => props.title);
  return <h1 class="sr-only">{props.title}</h1>;
}

/**
 * A detail page's error: a 404 reads the same whether hidden or missing, and
 * names what was asked for.
 */
function DetailError(props: {
  error: unknown;
  retry: () => void;
  notFound: string;
  title: string;
}) {
  return (
    <Show
      when={isNotFound(props.error)}
      fallback={
        <>
          <UnreadHeading title={props.title} />
          <ErrorCard error={props.error} retry={props.retry} />
        </>
      }
    >
      <NotFoundCard title={props.notFound} />
    </Show>
  );
}

/**
 * The frame of a detail page: while it loads and when it fails, the way back
 * stays above, where the loaded page's heading puts it.
 */
export function DetailPage(
  props: ParentProps<{
    back: JSX.Element;
    /** The page's name until its record is read. */
    title: string;
    notFound: string;
    /** Stands in for what the page starts with. */
    skeleton?: JSX.Element;
  }>,
) {
  const retry = useRetry();
  return (
    <Page>
      <Errored
        fallback={(error, reset) => (
          <>
            <div class="mb-4">{props.back}</div>
            <DetailError
              error={error()}
              retry={() => retry(reset)}
              notFound={props.notFound}
              title={props.title}
            />
          </>
        )}
      >
        <Loading
          fallback={
            <>
              <UnreadHeading title={props.title} />
              <div class="mb-2">{props.back}</div>
              <Skeleton class="h-9 w-72 max-w-full rounded-md" />
              <Skeleton class="mt-2 mb-6 h-4 w-48 rounded-md" />
              <div class="grid gap-4 lg:gap-6">
                {props.skeleton ?? <Skeleton class="h-24 rounded-card" />}
                <Skeleton class="h-72 rounded-card" />
              </div>
            </>
          }
        >
          {props.children}
        </Loading>
      </Errored>
    </Page>
  );
}

// Static class names, so Tailwind finds them.
const columnsFrom1024 = [
  "",
  "lg:grid-cols-1",
  "lg:grid-cols-2",
  "lg:grid-cols-3",
  "lg:grid-cols-4",
];
const spanFrom1024 = ["", "", "lg:col-span-2", "lg:col-span-3"];

/**
 * Label and value pairs in balanced rows: two columns, and from 1024px up to
 * four, as many per row as keeps the rows even. The last cell of a short row
 * takes the rest of it, so no row ends in a hole.
 */
export function Facts(props: {
  items: { label: string; value: JSX.Element; note?: string }[];
}) {
  const columns = () => {
    const n = props.items.length;
    return n <= 4 ? Math.max(1, n) : Math.min(4, Math.ceil(n / 2));
  };
  const lastClass = (index: number) => {
    const n = props.items.length;
    if (index !== n - 1) return "";
    const phone = n % 2 === 1 ? "col-span-2" : "";
    const rest = columns() - ((n - 1) % columns());
    return cn(phone, rest > 1 ? spanFrom1024[rest] : phone && "lg:col-span-1");
  };
  return (
    <Card class="overflow-hidden">
      {/* Cells draw their top and left borders; the card clips the outer ones. */}
      <dl
        class={cn("-mt-px -ml-px grid grid-cols-2", columnsFrom1024[columns()])}
      >
        <For each={props.items} keyed={(item) => item.label}>
          {(item, index) => (
            <div
              class={cn(
                "min-w-0 border-t border-l border-line px-4 py-3 sm:px-5",
                lastClass(index()),
              )}
            >
              <dt class="text-xs font-medium text-ink-2">{item().label}</dt>
              <dd class="mt-1 text-sm font-medium tabular text-ink">
                {item().value}
              </dd>
              <Show when={item().note}>
                <dd class="mt-0.5 text-xs text-ink-3">{item().note}</dd>
              </Show>
            </div>
          )}
        </For>
      </dl>
    </Card>
  );
}
