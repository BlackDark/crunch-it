import { type QueryClient, useQueryClient } from "@tanstack/solid-query";
import type { AnyRouter } from "@tanstack/solid-router";

/** Reads every failed query again, then shows the boundary's content again. */
function retryQueries(client: QueryClient, reset: () => void) {
  void client.refetchQueries({
    predicate: (query) => query.state.status === "error",
  });
  reset();
}

/**
 * Retry for an error boundary: reads every failed query again, including
 * those of sections inside the boundary, then shows the content again.
 */
export function useRetry() {
  const client = useQueryClient();
  return (reset: () => void) => retryQueries(client, reset);
}

/**
 * Retry for a page the router failed: a failed `beforeLoad` or loader keeps
 * its match in error until the router loads it again.
 */
export function retryPage(
  client: QueryClient,
  router: AnyRouter,
  reset: () => void,
) {
  retryQueries(client, reset);
  return router.invalidate();
}
