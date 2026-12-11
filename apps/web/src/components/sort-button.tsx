import { ArrowDown, ArrowUp } from "lucide";
import { Show } from "solid-js";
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
