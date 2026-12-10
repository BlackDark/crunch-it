import "@fontsource-variable/inter";
import "./styles.css";
import { render } from "@solidjs/web";
import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/solid-query";
import { createRouter, RouterProvider } from "@tanstack/solid-router";
import { SignedOut } from "./lib/api.ts";
import { routeTree } from "./routeTree.gen.ts";

const queryClient: QueryClient = new QueryClient({
  // A session that ends while the app is open sends the user to sign in.
  queryCache: new QueryCache({
    onError: (error) => {
      if (error instanceof SignedOut) {
        queryClient.clear();
        void router.navigate({ to: "/sign-in" });
      }
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (failures, error) => !(error instanceof SignedOut) && failures < 2,
    },
  },
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
});

declare module "@tanstack/solid-router" {
  interface Register {
    router: typeof router;
  }
}

const root = document.getElementById("root");
if (root)
  render(
    () => (
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    ),
    root,
  );
