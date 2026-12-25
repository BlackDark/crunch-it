import { Dynamic, type JSX } from "@solidjs/web";
import { useQueryClient } from "@tanstack/solid-query";
import { Link, useRouter } from "@tanstack/solid-router";
import type { IconNode } from "lucide";
import { CircleAlert, ExternalLink, FolderSearch, SearchX } from "lucide";
import {
  createEffect,
  Errored,
  Loading,
  type ParentProps,
  Show,
} from "solid-js";
import { announce } from "../lib/announce.ts";
import { ApiError } from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import { focusMain } from "../lib/focus.ts";
import { usePageTitle } from "../lib/page-title.ts";
import { retryPage, useRetry } from "../lib/retry.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { Page } from "./page.tsx";
import { Button, buttonVariants } from "./ui/button.tsx";
import { Card } from "./ui/card.tsx";
import { Skeleton } from "./ui/skeleton.tsx";

export function EmptyState(
  props: ParentProps<{
    title: string;
    body?: string;
    icon?: IconNode;
    class?: string;
    /** The title is the page's heading, or an error to read out at once. */
    role?: "heading" | "alert";
  }>,
) {
  return (
    <div
      class={cn(
        "flex flex-col items-center justify-center px-6 py-12 text-center",
        props.class,
      )}
    >
      <div class="grid size-11 place-items-center rounded-xl bg-raised text-ink-3 ring-1 ring-line">
        <Icon icon={props.icon ?? FolderSearch} class="size-5" />
      </div>
      <Dynamic
        component={props.role === "heading" ? "h1" : "p"}
        role={props.role === "alert" ? "alert" : undefined}
        class="mt-4 text-sm font-medium text-ink"
      >
        {props.title}
      </Dynamic>
      {props.body ? (
        <p class="mt-1 max-w-sm text-sm leading-6 text-ink-2">{props.body}</p>
      ) : null}
      {props.children}
    </div>
  );
}

/** One quiet line in a card, for a section with nothing to list. */
export function EmptyLine(props: { children: string }) {
  return (
    <p class="border-t border-line px-5 py-3 text-sm text-ink-3">
      {props.children}
    </p>
  );
}

/** An empty list that a filter emptied, with a way back to everything. */
export function FilteredEmptyState(props: {
  title: string;
  onClear: () => void;
}) {
  createEffect(() => props.title, announce);
  return (
    <EmptyState icon={SearchX} title={props.title}>
      <Button
        size="sm"
        class="mt-4"
        onClick={() => {
          props.onClear();
          focusMain();
        }}
      >
        {m.filters_clear()}
      </Button>
    </EmptyState>
  );
}

/** A friendly message; the server's own words only as a quiet detail. */
export function ErrorState(props: { error: unknown; retry: () => void }) {
  const detail = () =>
    props.error instanceof Error ? props.error.message : String(props.error);
  return (
    <EmptyState
      icon={CircleAlert}
      role="alert"
      title={m.error_title()}
      body={m.error_body()}
    >
      <Button
        class="mt-4"
        onClick={() => {
          props.retry();
          focusMain();
        }}
      >
        {m.error_retry()}
      </Button>
      <Show when={detail()}>
        <details class="mt-4 max-w-sm text-xs text-ink-3">
          <summary class="cursor-pointer rounded select-none hover:text-ink-2">
            {m.error_details()}
          </summary>
          <p class="mt-1 font-mono break-words">{detail()}</p>
        </details>
      </Show>
    </EmptyState>
  );
}

/** A section or page that could not be read, in a card like its content. */
export function ErrorCard(props: { error: unknown; retry: () => void }) {
  return (
    <Card>
      <ErrorState error={props.error} retry={props.retry} />
    </Card>
  );
}

/**
 * A card's content that reads its own data: while that loads or after it
 * fails, the card's heading and the rest of the page stay.
 */
export function CardSection(props: ParentProps<{ fallback: JSX.Element }>) {
  const retry = useRetry();
  return (
    <Errored
      fallback={(error, reset) => (
        <ErrorState error={error()} retry={() => retry(reset)} />
      )}
    >
      <Loading fallback={props.fallback}>{props.children}</Loading>
    </Errored>
  );
}

/**
 * Whether a record is missing: hidden ones answer 404 too, and an id that
 * cannot be one, such as "abc" in the address, answers 400.
 */
export const isNotFound = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 404 ||
    error.status === 400 ||
    error.message === "not found");

/** A page or record that does not exist, or that the user cannot see; the title can name it. */
export function NotFoundCard(props: { title: string }) {
  usePageTitle(() => props.title);
  return (
    <Card>
      <EmptyState
        icon={SearchX}
        role="heading"
        title={props.title}
        body={m.not_found_body()}
      >
        <Link to="/" class={buttonVariants({ class: "mt-4" })}>
          {m.not_found_home()}
        </Link>
      </EmptyState>
    </Card>
  );
}

/** The page for an address that matches no route. */
export function NotFoundPage() {
  return (
    <Page>
      <NotFoundCard title={m.not_found_title()} />
    </Page>
  );
}

/** A page that failed beyond its own error states; the app's frame stays. */
export function PageError(props: { error: unknown; reset: () => void }) {
  const client = useQueryClient();
  const router = useRouter();
  return (
    <Page>
      <ErrorCard
        error={props.error}
        retry={() => void retryPage(client, router, props.reset)}
      />
    </Page>
  );
}

/** A page still reading what its heading needs, inside the app's frame. */
export function PageSkeleton() {
  return (
    <Page>
      <Skeleton class="h-8 w-48 rounded-md" />
      <Skeleton class="mt-2 mb-6 h-4 w-72 max-w-full rounded-md" />
      <div class="grid gap-4 lg:gap-6">
        <Skeleton class="h-24 rounded-card" />
        <Skeleton class="h-72 rounded-card" />
      </div>
    </Page>
  );
}

/** An inline error message for a failed mutation. */
export function InlineError(props: { error: unknown; class?: string }) {
  return (
    <Show when={props.error instanceof Error ? props.error : undefined}>
      {(error) => (
        <p
          role="alert"
          class={cn(
            "flex items-center gap-2 text-sm text-critical-ink",
            props.class,
          )}
        >
          <Icon icon={CircleAlert} class="size-4 shrink-0" />
          {error().message}
        </p>
      )}
    </Show>
  );
}

/** An external link button opening the Project or Change Request on the Forge. */
export function ForgeLink(props: { href: string }) {
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noreferrer"
      class={buttonVariants({ variant: "secondary", size: "sm" })}
    >
      {m.forge_open()}
      <Icon icon={ExternalLink} class="size-3.5" />
    </a>
  );
}
