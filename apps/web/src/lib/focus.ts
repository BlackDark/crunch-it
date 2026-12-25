import { onCleanup } from "solid-js";

/** The page's content: where the focus goes when nothing nearer is left. */
export const focusMain = () =>
  document.getElementById("main")?.focus({ preventScroll: true });

/**
 * Gives the focus to the first target still on the page, when the control
 * that had it went away. Otherwise a keyboard user starts again at the top.
 * An action that ends after its own component is gone moves nothing.
 */
export function useRecoverFocus() {
  let gone = false;
  onCleanup(() => {
    gone = true;
  });
  return (...targets: (() => HTMLElement | null | undefined)[]) =>
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (gone || (active && active !== document.body)) return;
      const target = targets
        .map((find) => find())
        .find((element) => element?.isConnected);
      if (target) target.focus();
      else focusMain();
    });
}
