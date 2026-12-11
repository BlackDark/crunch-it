import type { QueryClient } from "@tanstack/solid-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/solid-router";
import { Errored, Loading } from "solid-js";
import { AppShell } from "../components/app-shell.tsx";
import { NotFoundPage } from "../components/states.tsx";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    component: () => <Outlet />,
    // An unknown address keeps the app's frame; a signed-out user is sent to
    // sign in by the query cache.
    notFoundComponent: () => (
      <Errored fallback={null}>
        <Loading fallback={null}>
          <AppShell>
            <NotFoundPage />
          </AppShell>
        </Loading>
      </Errored>
    ),
  },
);
