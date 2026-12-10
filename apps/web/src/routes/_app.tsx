import { createFileRoute, Outlet, redirect } from "@tanstack/solid-router";
import { AppShell } from "../components/app-shell.tsx";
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
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});
