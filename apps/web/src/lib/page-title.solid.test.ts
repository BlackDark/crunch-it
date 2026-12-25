import { createRoot, flush } from "solid-js";
import { beforeEach, expect, it, vi } from "vitest";
import { usePageTitle } from "./page-title.ts";

beforeEach(() => {
  vi.stubGlobal("document", { title: "" });
  return () => vi.unstubAllGlobals();
});

function open(title: string) {
  const close = createRoot((dispose) => {
    usePageTitle(() => title);
    return dispose;
  });
  flush();
  return () => {
    close();
    flush();
  };
}

it("keeps the next page's title when the page before it closes late", () => {
  const closeRuns = open("Runs");
  open("Run 12");
  closeRuns();
  expect(document.title).toBe("Run 12 · crunch-it");
});

it("drops a page's title once no page names the tab", () => {
  open("Runs")();
  expect(document.title).toBe("crunch-it");
});
