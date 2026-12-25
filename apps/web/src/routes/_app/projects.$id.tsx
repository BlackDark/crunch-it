import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import { createSignal, Errored, For, Loading, Show } from "solid-js";
import { CapMeters } from "../../components/cap-meter.tsx";
import { ChangeRequestTable } from "../../components/change-request-table.tsx";
import { DetailPage } from "../../components/detail.tsx";
import { FindingPrecision } from "../../components/finding-precision.tsx";
import { ModelBreakdown } from "../../components/model-costs.tsx";
import { ArrowLink, BackLink, PageHeader } from "../../components/page.tsx";
import { ProjectSettingsCard } from "../../components/project-settings.tsx";
import { RunList } from "../../components/run-list.tsx";
import { Stat, Stats, StatsSkeleton } from "../../components/stat.tsx";
import {
  CardSection,
  EmptyLine,
  ErrorCard,
  ForgeLink,
} from "../../components/states.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import {
  type ChangeRequestSort,
  changeRequestsQuery,
  findingsOf,
  projectQuery,
  runsOf,
  tokensOf,
  usageQuery,
} from "../../lib/api.ts";
import { compact, cost, count, usdHeadline } from "../../lib/format.ts";
import { window } from "../../lib/range.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/projects/$id")({
  component: ProjectPage,
});

function ProjectPage() {
  const params = Route.useParams();
  const id = () => Number(params().id);
  const project = useQuery(() => projectQuery(id()));
  return (
    <DetailPage
      back={<BackLink to="/">{m.nav_overview()}</BackLink>}
      title={m.col_project()}
      notFound={m.project_not_found()}
      skeleton={<StatsSkeleton />}
    >
      <PageHeader
        back={<BackLink to="/">{m.nav_overview()}</BackLink>}
        title={project.data.path}
        heading={<span class="font-mono">{project.data.path}</span>}
        subtitle={m.project_subtitle()}
      >
        <ForgeLink href={project.data.forgeUrl} />
      </PageHeader>
      {/* Its sections read nothing for a Project that does not exist. */}
      <Show when={project.isSuccess}>
        <ProjectBody id={id()} />
      </Show>
    </DetailPage>
  );
}

function ProjectBody(props: { id: number }) {
  const retry = useRetry();
  const project = useQuery(() => projectQuery(props.id));
  const range = window("30");
  const usage = useQuery(() =>
    usageQuery({ ...range, project: props.id, by: "project" }),
  );
  const [sort, setSort] = createSignal<{
    sort: ChangeRequestSort;
    dir: "asc" | "desc";
  }>({ sort: "last", dir: "desc" });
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
  const runs = () => {
    const row = total();
    return row ? runsOf(row) : 0;
  };
  const tokens = () => {
    const row = total();
    return row ? tokensOf(row) : 0;
  };
  const findings = () => {
    const row = total();
    return row ? findingsOf(row) : 0;
  };

  return (
    <div class="grid grid-cols-1 gap-4 lg:gap-6">
      <Errored
        fallback={(error, reset) => (
          <ErrorCard error={error()} retry={() => retry(reset)} />
        )}
      >
        <Loading fallback={<StatsSkeleton />}>
          <Stats>
            <Stat
              label={m.project_spend_title()}
              value={cost(
                total()?.cost_usd ?? 0,
                total()?.cost_is_lower_bound ?? false,
                usdHeadline,
              )}
            />
            <Stat label={m.col_runs()} value={count(runs())} />
            <Stat label={m.col_tokens()} value={compact(tokens())} />
            <Stat label={m.col_findings()} value={count(findings())} />
          </Stats>
        </Loading>
      </Errored>
      <Card id="caps" class="scroll-mt-6">
        <CardHeader title={m.caps_title()} />
        {/* From 1024px the Project's and its groups' caps sit side by side. */}
        <div class="grid grid-cols-1 divide-y divide-line px-5 pb-2 lg:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] lg:gap-x-10 lg:divide-y-0">
          <For
            each={project.data.caps}
            keyed={(status) => `${status.scope}:${status.name}`}
            fallback={
              <p class="py-3 text-sm text-ink-3">{m.project_caps_none()}</p>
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
          fallback={<EmptyLine>{m.project_runs_none()}</EmptyLine>}
        >
          <RunList
            runs={project.data.runs.map((run) => ({
              ...run,
              changeRequest: { iid: run.iid, title: run.title },
            }))}
          />
        </Show>
      </Card>
      <Card>
        <CardHeader
          title={m.project_changes_title()}
          subtitle={
            sort().sort === "last" && sort().dir === "desc"
              ? m.project_changes_subtitle()
              : m.project_changes_subtitle_sorted()
          }
          actions={
            <ArrowLink to="/change-requests" search={{ project: props.id }}>
              {m.nav_changes()}
            </ArrowLink>
          }
        />
        <CardSection fallback={<Skeleton class="mx-5 mb-5 h-64 rounded-lg" />}>
          <Show
            when={changes.data.rows.length > 0}
            fallback={<EmptyLine>{m.cr_none()}</EmptyLine>}
          >
            <ChangeRequestTable
              limit={10}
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
        </CardSection>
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
