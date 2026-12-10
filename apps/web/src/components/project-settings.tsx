import { useQuery } from "@tanstack/solid-query";
import { ExternalLink, TriangleAlert } from "lucide";
import {
  createSignal,
  Errored,
  For,
  Loading,
  Match,
  Show,
  Switch,
} from "solid-js";
import {
  type EffectiveSetting,
  type LayerSource,
  type ProjectSettings,
  projectSettingsQuery,
} from "../lib/api.ts";
import { useRetry } from "../lib/retry.ts";
import { m } from "../paraglide/messages.js";
import { Icon } from "./icon.tsx";
import { ErrorState } from "./states.tsx";
import { Badge } from "./ui/badge.tsx";
import { Card, CardHeader } from "./ui/card.tsx";
import { Skeleton } from "./ui/skeleton.tsx";

/**
 * What a Run on the default branch would read, and the layer each value comes
 * from. Read-only: settings change in the files linked at the bottom.
 */
export function ProjectSettingsCard(props: { id: number }) {
  const retry = useRetry();
  const settings = useQuery(() => projectSettingsQuery(props.id));
  return (
    <Card>
      <CardHeader
        title={m.settings_title()}
        subtitle={m.settings_subtitle()}
        actions={<Badge>{m.settings_read_only()}</Badge>}
      />
      <Errored
        fallback={(error, reset) => (
          <ErrorState error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading fallback={<Skeleton class="mx-5 mb-5 h-72 rounded-lg" />}>
          <SettingsBody settings={settings.data} />
        </Loading>
      </Errored>
    </Card>
  );
}

function SettingsBody(props: { settings: ProjectSettings }) {
  return (
    <>
      <p class="px-5 pb-3 text-[13px] text-ink-2">
        <Show
          when={props.settings.branch}
          fallback={m.settings_no_branch()}
          keyed
        >
          {(branch) => m.settings_branch({ branch })}
        </Show>
      </p>
      <Show when={props.settings.notices.length > 0}>
        <div
          role="status"
          class="mx-5 mb-3 rounded-lg bg-warning/10 px-3 py-2 text-[13px] text-warning-ink ring-1 ring-warning/25 ring-inset"
        >
          <p class="flex items-center gap-1.5 font-medium">
            <Icon icon={TriangleAlert} class="size-3.5" />
            {m.settings_notices()}
          </p>
          <ul class="mt-1 list-disc pl-5">
            <For each={props.settings.notices}>
              {(notice) => <li>{notice}</li>}
            </For>
          </ul>
        </div>
      </Show>
      <div class="scrollbar-thin overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="border-y border-line bg-raised/40 text-xs text-ink-3">
            <tr>
              <th scope="col" class="py-2.5 pr-3 pl-5 text-left font-medium">
                {m.settings_col_key()}
              </th>
              <th scope="col" class="px-3 py-2.5 text-left font-medium">
                {m.settings_col_value()}
              </th>
              <th scope="col" class="py-2.5 pr-5 pl-3 text-left font-medium">
                {m.settings_col_source()}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            <For each={props.settings.settings} keyed={(s) => s.key}>
              {(setting) => <SettingRow setting={setting()} />}
            </For>
          </tbody>
        </table>
      </div>
      <dl class="grid gap-4 border-t border-line px-5 py-4 text-[13px] sm:grid-cols-3">
        <div>
          <dt class="text-xs font-medium text-ink-3">{m.settings_files()}</dt>
          <dd class="mt-1.5 grid gap-1">
            <For
              each={props.settings.files}
              fallback={<span class="text-ink-3">—</span>}
            >
              {(file) => (
                <span class="flex flex-wrap items-center gap-1.5">
                  <a
                    href={file.url}
                    target="_blank"
                    rel="noreferrer"
                    class="inline-flex items-center gap-1 font-medium text-accent-ink hover:underline"
                  >
                    {sourceLabel(file.source)}
                    <Icon icon={ExternalLink} class="size-3" />
                  </a>
                  <Show when={!file.found}>
                    <Badge>{m.settings_file_missing()}</Badge>
                  </Show>
                </span>
              )}
            </For>
          </dd>
        </div>
        <div>
          <dt class="text-xs font-medium text-ink-3">{m.settings_models()}</dt>
          <dd class="mt-1.5 grid gap-1">
            <Show
              when={props.settings.models}
              fallback={
                <span class="text-ink-3">{m.settings_models_none()}</span>
              }
              keyed
            >
              {(models) => (
                <For each={models}>
                  {(model) => (
                    <span>
                      <span class="text-ink-2">{model.role}</span>{" "}
                      <code class="font-mono text-xs text-ink">
                        {model.model}
                      </code>
                    </span>
                  )}
                </For>
              )}
            </Show>
          </dd>
        </div>
        <div>
          <dt class="text-xs font-medium text-ink-3">{m.settings_prompts()}</dt>
          <dd class="mt-1.5 text-ink-2">
            {props.settings.prompts.length > 0
              ? props.settings.prompts.join(", ")
              : m.settings_prompts_none()}
          </dd>
        </div>
      </dl>
      <p class="border-t border-line px-5 py-3 text-xs text-ink-3">
        {m.settings_caveat()}
      </p>
    </>
  );
}

function SettingRow(props: { setting: EffectiveSetting }) {
  return (
    <tr class="align-top">
      <td class="py-3 pr-3 pl-5">
        <code class="font-mono text-[13px] text-ink">{props.setting.key}</code>
        <p class="mt-0.5 max-w-sm text-xs leading-5 text-ink-3">
          {props.setting.description}
        </p>
        <p class="mt-0.5 text-xs text-ink-3">
          {allowedLabel(props.setting.allowed)}
        </p>
      </td>
      <td class="px-3 py-3">
        <Show
          when={props.setting.parts && props.setting.parts.length > 0}
          fallback={<Value value={props.setting.value} />}
        >
          <ul class="grid gap-1.5">
            <For each={props.setting.parts}>
              {(part) => (
                <li class="flex flex-wrap items-start gap-1.5">
                  <Badge>{sourceLabel(part.source)}</Badge>
                  <Value value={part.value} />
                </li>
              )}
            </For>
          </ul>
        </Show>
        <div class="mt-1 flex flex-wrap gap-1.5">
          <Show when={props.setting.limitedBy} keyed>
            {(key) => (
              <Badge tone="warning">{m.settings_limited({ key })}</Badge>
            )}
          </Show>
          <Show when={props.setting.overridable}>
            <Badge tone="accent">{m.settings_overridable()}</Badge>
          </Show>
        </div>
      </td>
      <td class="py-3 pr-5 pl-3">
        <Switch>
          <Match when={props.setting.merge === "append"}>
            <span class="text-xs text-ink-3">{m.settings_appended()}</span>
          </Match>
          <Match when={props.setting.source} keyed>
            {(source) => <Badge>{sourceLabel(source)}</Badge>}
          </Match>
        </Switch>
      </td>
    </tr>
  );
}

function Value(props: { value: unknown }) {
  return (
    <Switch
      fallback={
        <code class="font-mono text-xs break-all text-ink">
          {String(props.value)}
        </code>
      }
    >
      <Match when={props.value === true}>
        <span class="text-ink">{m.settings_on()}</span>
      </Match>
      <Match when={props.value === false}>
        <span class="text-ink-2">{m.settings_off()}</span>
      </Match>
      <Match
        when={
          props.value === undefined ||
          props.value === "" ||
          (Array.isArray(props.value) && props.value.length === 0)
        }
      >
        <span class="text-ink-3">—</span>
      </Match>
      <Match when={Array.isArray(props.value)}>
        <ItemList items={props.value as unknown[]} />
      </Match>
      <Match when={typeof props.value === "string" && props.value.length > 80}>
        <p class="max-w-md text-xs leading-5 whitespace-pre-wrap text-ink">
          {String(props.value)}
        </p>
      </Match>
    </Switch>
  );
}

const shownItems = 4;

/** Long lists, like the default ignore globs, start folded. */
function ItemList(props: { items: unknown[] }) {
  const [open, setOpen] = createSignal(false);
  const hidden = () => props.items.length - shownItems;
  return (
    <div>
      <ul class="grid gap-0.5">
        <For each={open() ? props.items : props.items.slice(0, shownItems)}>
          {(item) => <li>{itemLabel(item)}</li>}
        </For>
      </ul>
      <Show when={!open() && hidden() > 0}>
        <button
          type="button"
          class="mt-1 text-xs font-medium text-accent-ink hover:underline"
          onClick={() => setOpen(true)}
        >
          {m.caps_more({ count: String(hidden()) })}
        </button>
      </Show>
    </div>
  );
}

function itemLabel(item: unknown) {
  if (item && typeof item === "object" && "path" in item) {
    const rule = item as { path: string; instructions: string };
    return (
      <span class="text-xs">
        <code class="font-mono text-ink">{rule.path}</code>
        <span class="text-ink-2">: {rule.instructions}</span>
      </span>
    );
  }
  return <code class="font-mono text-xs text-ink">{String(item)}</code>;
}

function allowedLabel(allowed: EffectiveSetting["allowed"]) {
  switch (allowed.kind) {
    case "enum":
      return m.settings_allowed_enum({ values: allowed.values.join(" · ") });
    case "boolean":
      return m.settings_allowed_boolean();
    case "integer":
      return m.settings_allowed_integer({ min: String(allowed.min) });
    case "list":
      return m.settings_allowed_list();
    case "pathInstructions":
      return m.settings_allowed_paths();
    default:
      return m.settings_allowed_text();
  }
}

export function sourceLabel(source: LayerSource) {
  switch (source.kind) {
    case "default":
      return m.settings_source_default();
    case "host":
      return m.settings_source_host();
    case "group":
      return m.settings_source_group({ path: source.path });
    default:
      return m.settings_source_project();
  }
}
