import { createEffect } from "solid-js";
import { m } from "../paraglide/messages.js";

let latest: symbol | undefined;

/** Names the browser tab after the page, until the page goes away. */
export function usePageTitle(title: () => string) {
  createEffect(title, (now) => {
    const mine = Symbol();
    latest = mine;
    document.title = `${now} · ${m.app_name()}`;
    // The next page may name the tab before this one is gone.
    return () => {
      if (latest === mine) document.title = m.app_name();
    };
  });
}
