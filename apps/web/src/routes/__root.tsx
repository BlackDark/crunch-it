import type { QueryClient } from "@tanstack/solid-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/solid-router";
import { Errored, Loading } from "solid-js";
import { AppShell } from "../components/app-shell.tsx";
import { ErrorState, NotFoundPage } from "../components/states.tsx";
import { useRetry } from "../lib/retry.ts";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    component: () => <Outlet />,
    // An unknown address keeps the app's frame; a signed-out user is sent to
    // sign in by the query cache.
    notFoundComponent: () => {
      const retry = useRetry();
      return (
        <Errored
          fallback={(error, reset) => (
            <main class="grid min-h-dvh place-items-center p-6">
              <ErrorState error={error()} retry={() => retry(reset)} />
            </main>
          )}
        >
          <Loading fallback={null}>
            <AppShell>
              <NotFoundPage />
            </AppShell>
          </Loading>
        </Errored>
      );
    },
  },
);
