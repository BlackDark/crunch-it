import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import { ArrowRight, CircleAlert, Lock } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";
import { z } from "zod";
import { Icon } from "../components/icon.tsx";
import { Button } from "../components/ui/button.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { providersQuery, signIn } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";

export const Route = createFileRoute("/sign-in")({
  validateSearch: z.object({
    failed: z.coerce.number().optional().catch(undefined),
  }),
  component: SignIn,
});

function GitlabMark() {
  return (
    <svg viewBox="0 0 24 24" class="size-5" aria-hidden="true">
      <path fill="#e24329" d="m12 21.4 3.7-11.3H8.3z" />
      <path fill="#fc6d26" d="M12 21.4 8.3 10.1H3.1z" />
      <path fill="#fca326" d="M3.1 10.1 2 13.5a.8.8 0 0 0 .3.9L12 21.4z" />
      <path fill="#e24329" d="M3.1 10.1h5.2L6.1 3.2a.4.4 0 0 0-.7 0z" />
      <path fill="#fc6d26" d="m12 21.4 3.7-11.3h5.2z" />
      <path fill="#fca326" d="m20.9 10.1 1.1 3.4a.8.8 0 0 1-.3.9L12 21.4z" />
      <path fill="#e24329" d="M20.9 10.1h-5.2l2.2-6.9a.4.4 0 0 1 .7 0z" />
    </svg>
  );
}

function SignIn() {
  const search = Route.useSearch();
  const providers = useQuery(() => providersQuery());
  const [leaving, setLeaving] = createSignal<string>();
  const [requestFailed, setRequestFailed] = createSignal(false);
  return (
    <div class="relative grid min-h-dvh place-items-center overflow-hidden px-4">
      <div
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_50%_at_50%_0%,var(--color-accent-soft),transparent_70%)]"
      />
      <div class="relative w-full max-w-[400px]">
        <div class="mb-8 flex items-center gap-3">
          <div class="grid size-10 place-items-center rounded-xl bg-accent text-white shadow-sm">
            <svg
              viewBox="0 0 24 24"
              class="size-[22px]"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M16.5 7.5a6 6 0 1 0 0 9" />
              <path d="M13 12h6" />
            </svg>
          </div>
          <span class="text-lg font-semibold tracking-tight">
            {m.app_name()}
          </span>
        </div>
        <h1 class="text-2xl font-semibold tracking-tight">
          {m.signin_title()}
        </h1>
        <p class="mt-2 text-sm leading-6 text-ink-2">{m.signin_lead()}</p>

        <Show when={search().failed || requestFailed()}>
          <div
            role="alert"
            class="mt-6 flex items-center gap-2 rounded-lg bg-critical/10 px-3 py-2.5 text-sm text-critical-ink ring-1 ring-critical/25 ring-inset"
          >
            <Icon icon={CircleAlert} />
            {m.signin_failed()}
          </div>
        </Show>

        <div class="mt-8 flex flex-col gap-3">
          <Loading fallback={<Skeleton class="h-11 w-full rounded-lg" />}>
            <For
              each={providers.data}
              fallback={
                <p class="rounded-lg bg-raised p-4 text-sm text-ink-2 ring-1 ring-line">
                  {m.signin_none()}
                </p>
              }
            >
              {(provider) => (
                <Button
                  size="lg"
                  variant="secondary"
                  class="w-full justify-start bg-surface"
                  disabled={leaving() !== undefined}
                  onClick={async () => {
                    setLeaving(provider.id);
                    setRequestFailed(false);
                    await signIn(provider.id).catch(() => {
                      setLeaving(undefined);
                      setRequestFailed(true);
                    });
                  }}
                >
                  <GitlabMark />
                  <span class="flex min-w-0 flex-1 flex-col text-left">
                    <span>
                      {m.signin_with({
                        forge:
                          provider.kind === "gitlab"
                            ? "GitLab"
                            : provider.label,
                      })}
                    </span>
                    <span class="truncate text-xs font-normal text-ink-3">
                      {provider.label}
                    </span>
                  </span>
                  <Icon icon={ArrowRight} class="text-ink-3" />
                </Button>
              )}
            </For>
          </Loading>
        </div>
        <p class="mt-8 flex gap-2 text-xs leading-5 text-ink-3">
          <Icon icon={Lock} class="mt-0.5 size-3.5" />
          {m.signin_scope()}
        </p>
      </div>
    </div>
  );
}
