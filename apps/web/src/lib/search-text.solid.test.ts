import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { useSearchText } from "./search-text.ts";

function box() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return createRoot(() => {
    const [q, setQ] = createSignal<string | undefined>(undefined, {
      ownedWrite: true,
    });
    const [otherFilter, setOtherFilter] = createSignal(0, { ownedWrite: true });
    const search = useSearchText(() => {
      otherFilter();
      return q();
    }, setQ);
    const read = () => {
      flush();
      return { text: search.text(), q: q() };
    };
    return { ...search, setQ, setOtherFilter, read };
  });
}

describe("useSearchText", () => {
  it("keeps a space typed at the end when the trimmed text reaches the address", () => {
    const search = box();
    search.onInput("fix ");
    vi.advanceTimersByTime(250);
    expect(search.read()).toEqual({ text: "fix ", q: "fix" });
  });

  it("keeps what is being typed when another filter changes the address", () => {
    const search = box();
    search.onInput("retry");
    search.setOtherFilter(1);
    expect(search.read()).toEqual({ text: "retry", q: undefined });
  });

  it("follows an address that changes elsewhere", () => {
    const search = box();
    search.onInput("fix ");
    vi.advanceTimersByTime(250);
    search.read();
    search.setQ("refund");
    expect(search.read().text).toBe("refund");
    search.setQ(undefined);
    expect(search.read().text).toBe("");
  });

  it("drops text that has not reached the address once cleared", () => {
    const search = box();
    search.onInput("fix");
    search.clear();
    vi.advanceTimersByTime(250);
    expect(search.read()).toEqual({ text: "", q: undefined });
  });
});
