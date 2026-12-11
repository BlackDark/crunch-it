import { QueryClient } from "@tanstack/solid-query";
import type { AnyRouter } from "@tanstack/solid-router";
import { describe, expect, it, vi } from "vitest";
import { retryPage } from "./retry.ts";

describe("retryPage", () => {
  it("reads failed queries again and loads the page's routes again", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let up = false;
    const me = {
      queryKey: ["me"],
      queryFn: async () => {
        if (!up) throw new Error("down");
        return { id: 1 };
      },
    };
    await client.fetchQuery(me).catch(() => {});
    up = true;
    // A failed beforeLoad stays in error until the router loads it again.
    const router = { invalidate: vi.fn(async () => {}) };
    const reset = vi.fn();

    await retryPage(client, router as unknown as AnyRouter, reset);

    expect(reset).toHaveBeenCalled();
    expect(router.invalidate).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(client.getQueryState(["me"])?.status).toBe("success"),
    );
  });
});
