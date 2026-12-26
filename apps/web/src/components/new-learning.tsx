import { useQuery } from "@tanstack/solid-query";
import { Plus } from "lucide";
import {
  createSignal,
  Errored,
  Loading,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import { groupsQuery, type Project } from "../lib/api.ts";
import { useCreateLearning } from "../lib/learning-actions.ts";
import { useRetry } from "../lib/retry.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { RuleField, ruleReady } from "./rule-field.tsx";
import { ErrorState, InlineError } from "./states.tsx";
import { Button, buttonVariants } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { Select } from "./ui/select.tsx";
import { Skeleton } from "./ui/skeleton.tsx";

/** Creates an active Learning of a Project or group the user maintains. */
export function NewLearning(props: {
  projects: Project[];
  onCreated: (id: number) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const retry = useRetry();
  return (
    <Dialog
      open={open()}
      onOpenChange={setOpen}
      triggerClass={buttonVariants({ variant: "primary" })}
      trigger={
        <>
          <Icon icon={Plus} />
          {m.learning_new()}
        </>
      }
      title={m.learning_new_title()}
      description={m.learning_new_description()}
    >
      <Errored
        fallback={(error, reset) => (
          <ErrorState error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading fallback={<Skeleton class="h-48 rounded-lg" />}>
          <Form
            projects={props.projects}
            onCancel={() => setOpen(false)}
            onCreated={(id) => {
              setOpen(false);
              props.onCreated(id);
            }}
          />
        </Loading>
      </Errored>
    </Dialog>
  );
}

function Form(props: {
  projects: Project[];
  onCreated: (id: number) => void;
  onCancel: () => void;
}) {
  // Group roles are read from the Forge, so only once the dialog opens.
  const groups = useQuery(() => groupsQuery());
  const create = useCreateLearning();
  const owners = () => [
    ...props.projects
      .filter((p) => p.canEdit)
      .map((p) => ({
        value: `project:${p.id}`,
        label: m.learning_owner_project({ path: p.path }),
      })),
    ...groups.data
      .filter((g) => g.canEdit)
      .map((g) => ({
        value: `group:${g.path}`,
        label: m.learning_owner_group({ path: g.path }),
      })),
  ];
  // A single place to add it to is picked already; among several, the user picks.
  const [owner, setOwner] = createSignal<string>();
  const chosen = () =>
    owner() ?? (owners().length === 1 ? owners()[0]?.value : undefined);
  const [text, setText] = createSignal("");
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  let form: HTMLFormElement | undefined;
  // The dialog focused itself while the groups were still being read.
  onSettled(() =>
    form?.querySelector<HTMLElement>("button, textarea")?.focus(),
  );
  const submit = () => {
    const value = chosen();
    if (!value || !ruleReady(text()) || create.isPending) return;
    const [scope, key] = [
      value.slice(0, value.indexOf(":")),
      value.slice(value.indexOf(":") + 1),
    ];
    // A refusal shows from the mutation's state; only success closes.
    create
      .mutate(
        scope === "group"
          ? { scope: "group", groupPath: key, text: text() }
          : { scope: "project", projectId: Number(key), text: text() },
      )
      .then(
        ({ id }) => {
          if (!closed) props.onCreated(id);
        },
        () => {},
      );
  };
  return (
    <Show
      when={owners().length > 0}
      fallback={<p class="text-sm text-ink-2">{m.learning_new_nowhere()}</p>}
    >
      <form
        ref={(el) => (form = el)}
        class="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div class="grid gap-1.5">
          <span class="text-xs font-medium text-ink-2" aria-hidden="true">
            {m.learning_new_owner()}
          </span>
          <Select
            label={m.learning_new_owner()}
            value={chosen() ?? ""}
            options={owners()}
            onChange={setOwner}
            placeholder={m.learning_new_owner_placeholder()}
            class="w-full"
            inline
          />
        </div>
        <RuleField
          value={text()}
          onInput={setText}
          onSubmit={submit}
          labelled
        />
        <InlineError error={create.isError ? create.error : undefined} />
        <div class="flex justify-end gap-2">
          <Button onClick={() => props.onCancel()}>{m.action_cancel()}</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!chosen() || !ruleReady(text())}
            inactive={create.isPending}
          >
            {create.isPending ? m.action_working() : m.learning_new_create()}
          </Button>
        </div>
      </form>
    </Show>
  );
}
