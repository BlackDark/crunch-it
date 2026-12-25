import { QueryClient, QueryClientProvider } from "@tanstack/solid-query";
import { createComponent, createEffect, createRoot, flush } from "solid-js";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  useEditLearning,
  useIsChanging,
  useLearningAction,
  usePromoteLearning,
  useRestoreReset,
} from "./learning-actions.ts";

// solid-query reports no running mutations unless it is loaded in a browser.
vi.hoisted(() => {
  vi.stubGlobal("window", globalThis);
});

/** Runs `use` the way a component does, with its own client. */
function mount<T>(client: QueryClient, use: () => T): T {
  let result: T | undefined;
  const dispose = createRoot((dispose) => {
    const view = createComponent(QueryClientProvider, {
      client,
      get children() {
        result = use();
        return null;
      },
    });
    // Solid disposes of what nothing observes, as a rendered page would.
    createEffect(view as unknown as () => unknown, () => {});
    return dispose;
  });
  onTestFinished(dispose);
  flush();
  return result as T;
}

/** A server that answers each request when the test says so. */
function heldServer() {
  const sent: string[] = [];
  const answers: (() => void)[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    sent.push(`${init?.method} ${url} ${init?.body ?? ""}`.trim());
    return new Promise<Response>((resolve) =>
      answers.push(() => resolve(Response.json({ ok: true }))),
    );
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return { sent, answerNext: () => answers.shift()?.() };
}

it("reports a running change to its own Learning only, on every page", async () => {
  const server = heldServer();
  const client = new QueryClient();
  const action = mount(client, useLearningAction);
  const edit = mount(client, useEditLearning);
  // Leaving a Learning and coming back mounts its controls again.
  const changing = mount(client, useIsChanging);
  const isChanging = (id: number) => {
    flush();
    return changing({ id, resetId: null });
  };

  const disabled = action.mutate({ id: 1, action: "disable" });
  await vi.waitFor(() => expect(isChanging(1)).toBe(true));
  expect(isChanging(2)).toBe(false);

  const saved = edit.mutate({ id: 2, text: "Use tabs" });
  await vi.waitFor(() => expect(isChanging(2)).toBe(true));
  expect(server.sent).toEqual([
    expect.stringMatching(/^POST .*learnings\/1\/disable/),
    expect.stringMatching(/^PUT .*learnings\/2 .*Use tabs/),
  ]);

  server.answerNext();
  await disabled;
  await vi.waitFor(() => expect(isChanging(1)).toBe(false));
  expect(isChanging(2)).toBe(true);

  server.answerNext();
  await saved;
  await vi.waitFor(() => expect(isChanging(2)).toBe(false));
});

it("keeps a change running until the Learnings are read again", async () => {
  const server = heldServer();
  const client = new QueryClient();
  const readAgain = Promise.withResolvers<void>();
  vi.spyOn(client, "invalidateQueries").mockReturnValue(readAgain.promise);
  const promote = mount(client, usePromoteLearning);
  const changing = mount(client, useIsChanging);
  const isChanging = () => {
    flush();
    return changing({ id: 1, resetId: null });
  };

  const promoted = promote.mutate({ id: 1, groupPath: "acme" });
  await vi.waitFor(() => expect(server.sent).toHaveLength(1));
  server.answerNext();
  await vi.waitFor(() => expect(client.invalidateQueries).toHaveBeenCalled());
  expect(isChanging()).toBe(true);

  readAgain.resolve();
  await promoted;
  await vi.waitFor(() => expect(isChanging()).toBe(false));
});

it("counts restoring a reset as a change to each Learning it disabled", async () => {
  const server = heldServer();
  const client = new QueryClient();
  const restore = mount(client, useRestoreReset);
  const changing = mount(client, useIsChanging);
  const isChanging = (id: number, resetId: number | null) => {
    flush();
    return changing({ id, resetId });
  };

  const restored = restore.mutate({ resetId: 5 });
  await vi.waitFor(() => expect(isChanging(1, 5)).toBe(true));
  expect(isChanging(2, 5)).toBe(true);
  expect(isChanging(5, null)).toBe(false);
  expect(isChanging(3, 6)).toBe(false);

  server.answerNext();
  await restored;
});
