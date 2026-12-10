import type { IconNode } from "lucide";
import { CircleAlert, FolderSearch } from "lucide";
import type { ParentProps } from "solid-js";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { Button } from "./ui/button.tsx";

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

export function ErrorState(props: { error: unknown; retry: () => void }) {
  return (
    <EmptyState
      icon={CircleAlert}
      title={m.error_title()}
      body={
        props.error instanceof Error ? props.error.message : String(props.error)
      }
    >
      <Button class="mt-4" onClick={() => props.retry()}>
        {m.error_retry()}
      </Button>
    </EmptyState>
  );
}
