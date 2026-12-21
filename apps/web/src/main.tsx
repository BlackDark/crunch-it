import "@fontsource-variable/inter";
import "./styles.css";
import { render } from "@solidjs/web";
import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/solid-query";
import { createRouter, RouterProvider } from "@tanstack/solid-router";
import { NotFoundPage, PageError } from "./components/states.tsx";
import { SignedOut } from "./lib/api.ts";
import { queryDefaults } from "./lib/query.ts";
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
  ...queryDefaults,
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  defaultNotFoundComponent: NotFoundPage,
  defaultErrorComponent: PageError,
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
