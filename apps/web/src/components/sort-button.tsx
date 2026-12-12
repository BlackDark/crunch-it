import { ArrowDown, ArrowUp } from "lucide";
import { Show } from "solid-js";
import { cn } from "../lib/cn.ts";
import { Icon } from "./icon.tsx";

/** A column header's sort control; the active column shows its direction. */
export function SortButton(props: {
  label: string;
  active: boolean;
  desc: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class={[
        "-mx-1 inline-flex items-center gap-1 rounded-md px-1 hover:text-ink",
        { "text-ink": props.active },
      ]}
      onClick={() => props.onClick()}
    >
      {props.label}
      <Show when={props.active}>
        <Icon icon={props.desc ? ArrowDown : ArrowUp} class="size-3" />
      </Show>
    </button>
  );
}

/** A sortable `<th scope="col">` with `aria-sort` and {@link SortButton}. */
export function SortHeader(props: {
  label: string;
  active: boolean;
  desc: boolean;
  onClick: () => void;
  rowspan?: number;
  class?: string;
}) {
  return (
    <th
      scope="col"
      rowspan={props.rowspan}
      class={cn("px-3 py-2.5 font-medium", props.class)}
      aria-sort={
        props.active ? (props.desc ? "descending" : "ascending") : "none"
      }
    >
      <SortButton
        label={props.label}
        active={props.active}
        desc={props.desc}
        onClick={props.onClick}
      />
    </th>
  );
}
