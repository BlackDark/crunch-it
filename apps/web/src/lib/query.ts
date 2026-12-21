import type { QueryClientConfig } from "@tanstack/solid-query";
import { isClientError, SignedOut } from "./api.ts";

/**
 * solid-js 2.0.5 keeps the previous data in a projection when its source
 * comes back to an object it showed before (solidjs/solid#5374), and
 * solid-query builds `query.data` that way from the cached data. A shallow
 * copy per read makes the projection reconcile it again.
 */
const freshCopy = (data: unknown) =>
  Array.isArray(data)
    ? [...data]
    : data && typeof data === "object"
      ? { ...data }
      : data;

export const queryDefaults = {
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      select: freshCopy,
      // A missing or hidden record stays missing: show it at once.
      retry: (failures: number, error: Error) =>
        !(error instanceof SignedOut) && !isClientError(error) && failures < 2,
    },
  },
} satisfies QueryClientConfig;
