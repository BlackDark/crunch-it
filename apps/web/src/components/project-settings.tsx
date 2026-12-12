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
import { cn } from "../lib/cn.ts";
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

/** A notice from the server, whose `keys` are code. */
function Notice(props: { text: string }) {
  return (
    <For each={props.text.split("`")} keyed={false}>
      {(part, index) =>
        index % 2 === 1 ? (
          <code class="rounded bg-warning/15 px-1 font-mono text-[12px]">
            {part()}
          </code>
        ) : (
          part()
        )
      }
    </For>
  );
}

function SettingsBody(props: { settings: ProjectSettings }) {
  return (
    <>
      <p class="px-5 pb-3 text-[13px] text-ink-2">
        <Show when={props.settings.branch} fallback={m.settings_no_branch()}>
          {(branch) => m.settings_branch({ branch: branch() })}
        </Show>
      </p>
      <Show when={props.settings.notices.length > 0}>
        <div
          role="status"
          class="mx-5 mb-3 rounded-lg bg-warning/10 px-3 py-2 text-[13px] text-warning-ink ring-1 ring-warning/25 ring-inset"
        >
          <p class="flex items-center gap-1.5 font-medium">
            <Icon icon={TriangleAlert} class="size-3.5" />
            {m.settings_notices({ count: props.settings.notices.length })}
          </p>
          <ul class="mt-1 list-disc pl-5">
            <For each={props.settings.notices}>
              {(notice) => (
                <li>
                  <Notice text={notice} />
                </li>
              )}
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
          {/* A body per setting, so its lines per layer share one rule. */}
          <For each={props.settings.settings} keyed={(s) => s.key}>
            {(setting) => (
              <tbody class="border-b border-line last:border-b-0">
                <SettingRow setting={setting()} />
              </tbody>
            )}
          </For>
        </table>
      </div>
      <dl class="grid gap-4 border-t border-line px-5 py-4 text-[13px] sm:grid-cols-3">
        <div>
          <dt class="text-xs font-medium text-ink-3">{m.settings_files()}</dt>
          <dd class="mt-1.5 grid gap-1">
            <For
              each={props.settings.files}
              keyed={(file) => file.url}
              fallback={<span class="text-ink-3">{m.placeholder()}</span>}
            >
              {(file) => (
                <span class="flex flex-wrap items-center gap-1.5">
                  <a
                    href={file().url}
                    target="_blank"
                    rel="noreferrer"
                    class="inline-flex items-center gap-1 font-medium text-accent-ink hover:underline"
                  >
                    {sourceLabel(file().source)}
                    <Icon icon={ExternalLink} class="size-3" />
                  </a>
                  <Show when={!file().found}>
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
              fallback={<span class="text-ink-3">{m.placeholder()}</span>}
            >
              {(models) => (
                <For each={models()} keyed={(model) => model.role}>
                  {(model) => (
                    <span>
                      <span class="text-ink-2">{model().role}</span>{" "}
                      <code class="font-mono text-xs text-ink">
                        {model().model}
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
              : m.placeholder()}
          </dd>
        </div>
      </dl>
      <p class="border-t border-line px-5 py-3 text-xs text-ink-3">
        {m.settings_caveat()}
      </p>
    </>
  );
}

/**
 * One setting. A value every layer adds to gets a line per layer, each with
 * its source in the "Set by" column like any other value.
 */
function SettingRow(props: { setting: EffectiveSetting }) {
  const parts = () =>
    props.setting.parts && props.setting.parts.length > 0
      ? props.setting.parts
      : [{ value: props.setting.value, source: props.setting.source }];
  const hint = () => allowedLabel(props.setting.allowed);
  return (
    <For each={parts()}>
      {(part, index) => (
        <tr class="align-top">
          <Show when={index() === 0}>
            <td class="py-3 pr-3 pl-5" rowspan={parts().length}>
              <code class="font-mono text-[13px] text-ink">
                {props.setting.key}
              </code>
              <p class="mt-0.5 max-w-sm text-xs leading-5 text-ink-3">
                {props.setting.description}
              </p>
              <Show when={hint()}>
                <p class="mt-0.5 text-xs text-ink-3">{hint()}</p>
              </Show>
            </td>
          </Show>
          <td class={cn("px-3", index() > 0 ? "pb-3" : "py-3")}>
            <Value value={part.value} />
            <Show when={index() === parts().length - 1}>
              <div class="mt-1 flex flex-wrap gap-1.5 empty:hidden">
                <Show when={props.setting.limitedBy}>
                  {(key) => (
                    <Badge tone="warning">
                      {m.settings_limited({ key: key() })}
                    </Badge>
                  )}
                </Show>
                <Show when={props.setting.overridable}>
                  <Badge tone="accent">{m.settings_overridable()}</Badge>
                </Show>
              </div>
            </Show>
          </td>
          <td class={cn("pr-5 pl-3", index() > 0 ? "pb-3" : "py-3")}>
            <Show
              when={part.source}
              fallback={<span class="text-ink-3">{m.placeholder()}</span>}
            >
              {(source) => <Badge>{sourceLabel(source())}</Badge>}
            </Show>
          </td>
        </tr>
      )}
    </For>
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
        <code class="font-mono text-xs text-ink">{m.settings_on()}</code>
      </Match>
      <Match when={props.value === false}>
        <code class="font-mono text-xs text-ink-2">{m.settings_off()}</code>
      </Match>
      <Match
        when={
          props.value === undefined ||
          props.value === null ||
          props.value === "" ||
          (Array.isArray(props.value) && props.value.length === 0)
        }
      >
        <span class="text-ink-3">{m.placeholder()}</span>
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

/** Only hints that say more than the value shows: the choices and limits. */
function allowedLabel(allowed: EffectiveSetting["allowed"]) {
  switch (allowed.kind) {
    case "enum":
      return m.settings_allowed_enum({ values: allowed.values.join(" · ") });
    case "integer":
      return m.settings_allowed_integer({ min: String(allowed.min) });
    default:
      return undefined;
  }
}

function sourceLabel(source: LayerSource) {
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
