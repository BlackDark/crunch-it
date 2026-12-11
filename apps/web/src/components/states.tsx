import { Link } from "@tanstack/solid-router";
import type { IconNode } from "lucide";
import { CircleAlert, FolderSearch, SearchX } from "lucide";
import type { ParentProps } from "solid-js";
import { Show } from "solid-js";
import { ApiError } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { Page } from "./page.tsx";
import { Button, buttonVariants } from "./ui/button.tsx";
import { Card } from "./ui/card.tsx";

export function EmptyState(
  props: ParentProps<{
    title: string;
    body?: string;
    icon?: IconNode;
    class?: string;
  }>,
) {
  return (
    <div
      class={[
        "flex flex-col items-center justify-center px-6 py-12 text-center",
        props.class,
      ]}
    >
      <div class="grid size-11 place-items-center rounded-xl bg-raised text-ink-3 ring-1 ring-line">
        <Icon icon={props.icon ?? FolderSearch} class="size-5" />
      </div>
      <p class="mt-4 text-sm font-medium text-ink">{props.title}</p>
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
  return (
    <EmptyState icon={SearchX} title={props.title}>
      <Button size="sm" class="mt-4" onClick={() => props.onClear()}>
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
      title={m.error_title()}
      body={m.error_body()}
    >
      <Button class="mt-4" onClick={() => props.retry()}>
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

/** Whether an error is a 404: hidden and missing read the same. */
export const isNotFound = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 404 || error.message === "not found");

/** A page or record that does not exist, or that the user cannot see. */
export function NotFoundCard() {
  return (
    <Card>
      <EmptyState
        icon={SearchX}
        title={m.not_found_title()}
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
      <NotFoundCard />
    </Page>
  );
}
