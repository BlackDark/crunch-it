import { useQuery } from "@tanstack/solid-query";
import { Info } from "lucide";
import { Show } from "solid-js";
import { authorsQuery, meQuery, unknownAuthor } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { Select } from "./ui/select.tsx";

/** Whether this instance shows Change Request authors (`showAuthors`). */
export function useShowAuthors() {
  const me = useQuery(() => meQuery());
  return () => me.data?.showAuthors === true;
}

/**
 * The authors of the range's Change Requests in the Projects the viewer
 * maintains; hidden without `showAuthors`.
 */
export function AuthorSelect(props: {
  since: string;
  until: string;
  value?: string;
  onChange: (author: string | undefined) => void;
}) {
  const shown = useShowAuthors();
  const authors = useQuery(() => ({
    ...authorsQuery({ since: props.since, until: props.until }),
    enabled: shown(),
  }));
  // Read on the side, like the Project filter: the list never holds the page.
  const known = () => (authors.isSuccess ? authors.data : undefined);
  return (
    <Show when={shown()}>
      <Select
        label={m.col_author()}
        value={props.value ?? "all"}
        onChange={(value) =>
          props.onChange(value === "all" ? undefined : value)
        }
        options={[
          { value: "all", label: m.author_all() },
          // The chosen author stays listed even outside the range.
          ...[
            ...new Set([
              ...(known()?.authors ?? []),
              ...(props.value && props.value !== unknownAuthor
                ? [props.value]
                : []),
            ]),
          ].map((name) => ({ value: name, label: `@${name}` })),
          ...(known()?.unknown || props.value === unknownAuthor
            ? [{ value: unknownAuthor, label: m.author_unknown() }]
            : []),
        ]}
        class="w-full sm:w-44"
      />
    </Show>
  );
}

/** Says that an author filter counts only the Projects the viewer maintains. */
export function AuthorNotice(props: { author?: string }) {
  return (
    <Show when={props.author}>
      <p
        role="status"
        class="mb-4 flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-[13px] text-accent-ink ring-1 ring-accent/20 ring-inset"
      >
        <Icon icon={Info} class="size-3.5 shrink-0" />
        {m.author_notice()}
      </p>
    </Show>
  );
}
