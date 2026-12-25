import { createSignal } from "solid-js";

const [message, setMessage] = createSignal<{ text: string }>();

/** What screen readers were told last; `AppShell` holds the live region. */
export const announcement = message;

/** Tells screen readers what an action did, where only the page's content shows it. */
export const announce = (text: string) => {
  setMessage({ text });
};
