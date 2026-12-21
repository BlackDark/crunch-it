import { QueryClient } from "@tanstack/solid-query";
import { createProjection, createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { queryDefaults } from "./query.ts";

type Page = { rows: { id: number }[] };

/**
 * A projection over cached data the way solid-query 6 builds `query.data`:
 * `{ value }` around the cache entry of the current key, through `select`.
 */
function listOf(select: (data: unknown) => unknown) {
  const cache = new Map<string, Page>([
    ["a", { rows: [{ id: 1 }, { id: 2 }] }],
    ["b", { rows: [{ id: 3 }, { id: 1 }] }],
  ]);
  return createRoot(() => {
    const [key, setKey] = createSignal("a", { ownedWrite: true });
    const store = createProjection<{ value?: Page }>(
      () => ({ value: select(cache.get(key())) as Page }),
      {},
      { key: "id" },
    );
    const ids = () => {
      flush();
      return store.value?.rows.map((row) => row.id);
    };
    return { setKey, ids };
  });
}

describe("query defaults", () => {
  it("show a cached key's rows again after another key's", () => {
    const select = new QueryClient(queryDefaults).getDefaultOptions().queries
      ?.select as (data: unknown) => unknown;
    const list = listOf(select);

    expect(list.ids()).toEqual([1, 2]);
    list.setKey("b");
    expect(list.ids()).toEqual([3, 1]);
    list.setKey("a");
    expect(list.ids()).toEqual([1, 2]);
  });
});
