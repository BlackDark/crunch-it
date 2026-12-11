import { createFileRoute, Outlet, redirect } from "@tanstack/solid-router";
import { Loading } from "solid-js";
import { AppShell } from "../components/app-shell.tsx";
import { PageSkeleton } from "../components/states.tsx";
import { meQuery, SignedOut } from "../lib/api.ts";

/** Every page behind sign-in; a missing session goes to the sign-in page. */
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context }) => {
    try {
      await context.queryClient.ensureQueryData(meQuery());
    } catch (error) {
      if (error instanceof SignedOut) throw redirect({ to: "/sign-in" });
      throw error;
    }
  },
  // A page that waits for data before its own loading state shows keeps the
  // frame; the router's error component does the same for a failed page.
  component: () => (
    <AppShell>
      <Loading fallback={<PageSkeleton />}>
        <Outlet />
      </Loading>
    </AppShell>
  ),
});
