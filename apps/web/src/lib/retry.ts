import { useQueryClient } from "@tanstack/solid-query";

/**
 * Retry for an error boundary: reads every failed query again, including
 * those of sections inside the boundary, then shows the content again.
 */
export function useRetry() {
  const client = useQueryClient();
  return (reset: () => void) => {
    void client.refetchQueries({
      predicate: (query) => query.state.status === "error",
    });
    reset();
  };
}
