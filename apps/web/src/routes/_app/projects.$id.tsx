import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import { ArrowRight, ExternalLink, Wallet } from "lucide";
import { createSignal, Errored, For, Loading, Show } from "solid-js";
import { Page, PageHeader } from "../../components/app-shell.tsx";
import { CapMeters } from "../../components/cap-meter.tsx";
import { ChangeRequestTable } from "../../components/change-request-table.tsx";
import { DetailError } from "../../components/detail.tsx";
import { FindingPrecision } from "../../components/finding-precision.tsx";
import { Icon } from "../../components/icon.tsx";
import { ModelBreakdown } from "../../components/model-costs.tsx";
import { ProjectSettingsCard } from "../../components/project-settings.tsx";
import { RunList } from "../../components/run-list.tsx";
import { Stat } from "../../components/stat.tsx";
import { EmptyState } from "../../components/states.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  type ChangeRequestSort,
  changeRequestsQuery,
  projectQuery,
  usageQuery,
} from "../../lib/api.ts";
import { compact, count, usd } from "../../lib/format.ts";
import { window } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/projects/$id")({
  component: ProjectPage,
});

function ProjectPage() {
  const retry = useRetry();
  const params = Route.useParams();
  const id = () => Number(params().id);
  const project = useQuery(() => projectQuery(id()));
  return (
    <Page>
      <Errored
        fallback={(error, reset) => (
          <DetailError error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading
          fallback={
            <div class="grid gap-4">
              <Skeleton class="h-16 rounded-card" />
              <Skeleton class="h-24 rounded-card" />
              <Skeleton class="h-72 rounded-card" />
            </div>
          }
        >
          <PageHeader title={project.data.path} subtitle={m.range_30()}>
            <a
              href={project.data.forgeUrl}
              target="_blank"
              rel="noreferrer"
              class="flex items-center gap-1.5 text-[13px] font-medium text-accent-ink hover:underline"
            >
              {m.forge_open()}
              <Icon icon={ExternalLink} class="size-3.5" />
            </a>
          </PageHeader>
          <ProjectBody id={id()} />
        </Loading>
      </Errored>
    </Page>
  );
}

function ProjectBody(props: { id: number }) {
  const project = useQuery(() => projectQuery(props.id));
  const range = window("30");
  const usage = useQuery(() =>
    usageQuery({ ...range, project: props.id, by: "project" }),
  );
  const [sort, setSort] = createSignal<{
    sort: ChangeRequestSort;
    dir: "asc" | "desc";
  }>({ sort: "cost", dir: "desc" });
  const [page, setPage] = createSignal(1);
  const changes = useQuery(() =>
    changeRequestsQuery({
      ...range,
      project: props.id,
      ...sort(),
      page: page(),
    }),
  );
  const total = () => usage.data[0];
  const tokens = () => {
    const row = total();
    return row
      ? row.tokens_input +
          row.tokens_output +
          row.tokens_cache_read +
          row.tokens_cache_write
      : 0;
  };
  const runs = () => {
    const row = total();
    return row
      ? row.runs_review +
          row.runs_full_review +
          row.runs_reply +
          row.runs_cleanup
      : 0;
  };

  return (
    <div class="grid grid-cols-1 gap-4 lg:gap-6">
      <Loading
        fallback={
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            <For each={[1, 2, 3, 4]}>
              {() => <Skeleton class="h-[104px] rounded-card" />}
            </For>
          </div>
        }
      >
        <div class="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <Stat
            label={m.project_spend_title()}
            value={`${total()?.cost_is_lower_bound ? "≥ " : ""}${usd(total()?.cost_usd ?? 0)}`}
          />
          <Stat label={m.col_runs()} value={count(runs())} />
          <Stat label={m.col_tokens()} value={compact(tokens())} />
          <Stat
            label={m.col_findings()}
            value={count(
              (total()?.findings_open ?? 0) +
                (total()?.findings_fixed ?? 0) +
                (total()?.findings_dismissed ?? 0),
            )}
          />
        </div>
      </Loading>
      <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 lg:gap-6">
        <Card>
          <CardHeader title={m.caps_title()} />
          <div class="divide-y divide-line px-5">
            <For
              each={project.data.caps}
              keyed={(status) => `${status.scope}:${status.name}`}
              fallback={
                <EmptyState
                  icon={Wallet}
                  title={m.project_caps_none()}
                  class="py-8"
                />
              }
            >
              {(status) => <CapMeters status={status()} />}
            </For>
          </div>
        </Card>
        <Card>
          <CardHeader title={m.project_runs_title()} />
          <Show
            when={project.data.runs.length > 0}
            fallback={<EmptyState title={m.usage_none()} class="py-8" />}
          >
            <RunList
              runs={project.data.runs.map((run) => ({
                ...run,
                changeRequest: { iid: run.iid, title: run.title },
              }))}
            />
          </Show>
        </Card>
      </div>
      <Card>
        <CardHeader
          title={m.project_changes_title()}
          subtitle={m.project_changes_subtitle()}
          actions={
            <Link
              to="/change-requests"
              search={{ project: props.id }}
              class="flex items-center gap-1 text-[13px] font-medium text-accent-ink hover:underline"
            >
              {m.nav_changes()} <Icon icon={ArrowRight} class="size-3.5" />
            </Link>
          }
        />
        <Loading fallback={<Skeleton class="mx-5 mb-5 h-64 rounded-lg" />}>
          <Show
            when={changes.data.rows.length > 0}
            fallback={<EmptyState title={m.cr_none()} />}
          >
            <ChangeRequestTable
              page={changes.data}
              pageNumber={page()}
              onPage={setPage}
              sort={sort().sort}
              dir={sort().dir}
              onSort={(key, dir) => {
                setSort({ sort: key, dir });
                setPage(1);
              }}
            />
          </Show>
        </Loading>
      </Card>
      <ModelBreakdown
        since={range.since}
        until={range.until}
        project={props.id}
        scope={project.data.path}
      />
      <FindingPrecision
        since={range.since}
        until={range.until}
        project={props.id}
        scope={project.data.path}
      />
      <Show when={project.data.canEdit}>
        <ProjectSettingsCard id={props.id} />
      </Show>
    </div>
  );
}
