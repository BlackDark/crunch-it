import { createMemo, createSignal, onCleanup } from "solid-js";

/**
 * The text of a search box that filters by the address: what is typed reaches
 * the address, trimmed, 250 ms after the last key.
 */
export function useSearchText(
  address: () => string | undefined,
  commit: (q: string | undefined) => void,
) {
  const committed = createMemo(() => address() ?? "");
  // A new address replaces the text, except the trimmed form of what the box
  // holds: that would take away the space before the next word.
  const [text, setText] = createSignal<string>((typed) => {
    const q = committed();
    return typed?.trim() === q ? typed : q;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  return {
    text,
    onInput: (value: string) => {
      setText(value);
      clearTimeout(timer);
      timer = setTimeout(() => commit(value.trim() || undefined), 250);
    },
    /** Empties the box; the caller clears the address. */
    clear: () => {
      setText("");
      clearTimeout(timer);
    },
  };
}
