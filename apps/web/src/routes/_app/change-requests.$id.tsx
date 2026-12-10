import { useQuery } from "@tanstack/solid-query";
import { createFileRoute, Link } from "@tanstack/solid-router";
import { ChevronLeft, ExternalLink } from "lucide";
import { Errored, Loading, Show } from "solid-js";
import { Page, PageHeader } from "../../components/app-shell.tsx";
import { DetailError, Facts } from "../../components/detail.tsx";
import { Icon } from "../../components/icon.tsx";
import { ModelCostView } from "../../components/model-costs.tsx";
import { ProjectPath } from "../../components/project-path.tsx";
import { RunList } from "../../components/run-list.tsx";
import { ChangeRequestStateBadge } from "../../components/run-state.tsx";
import { EmptyState } from "../../components/states.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { changeRequestQuery } from "../../lib/api.ts";
import { count, usd } from "../../lib/format.ts";
import { changeRequestName } from "../../lib/labels.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/change-requests/$id")({
  component: ChangeRequestPage,
});

const cost = (value: number, lower: boolean) =>
  `${lower ? "≥ " : ""}${usd(value)}`;

function ChangeRequestPage() {
  const retry = useRetry();
  const params = Route.useParams();
  const detail = useQuery(() => changeRequestQuery(Number(params().id)));
  return (
    <Page>
      <Link
        to="/change-requests"
        class="mb-3 inline-flex items-center gap-1 text-[13px] font-medium text-ink-2 hover:text-ink"
      >
        <Icon icon={ChevronLeft} class="size-3.5" />
        {m.cr_title()}
      </Link>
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
          <PageHeader
            title={changeRequestName(detail.data)}
            subtitle={detail.data.project.path}
          >
            <a
              href={detail.data.forgeUrl}
              target="_blank"
              rel="noreferrer"
              class="flex items-center gap-1.5 text-[13px] font-medium text-accent-ink hover:underline"
            >
              {m.forge_open()}
              <Icon icon={ExternalLink} class="size-3.5" />
            </a>
          </PageHeader>
          <div class="grid grid-cols-1 gap-4 lg:gap-6">
            <Facts
              items={[
                {
                  label: m.col_state(),
                  value: <ChangeRequestStateBadge state={detail.data.state} />,
                },
                {
                  label: m.col_project(),
                  value: (
                    <Link
                      to="/projects/$id"
                      params={{ id: String(detail.data.project.id) }}
                      class="hover:text-accent-ink"
                    >
                      <ProjectPath
                        path={detail.data.project.path}
                        class="text-[13px]"
                      />
                    </Link>
                  ),
                },
                {
                  label: m.cr_total_cost(),
                  value: cost(
                    detail.data.totalCost,
                    detail.data.totalIsLowerBound,
                  ),
                },
                {
                  label: m.cr_findings(),
                  value: `${count(detail.data.findings.open)} ${m.col_open().toLowerCase()} · ${count(detail.data.findings.fixed)} ${m.col_fixed().toLowerCase()} · ${count(detail.data.findings.dismissed)} ${m.col_dismissed().toLowerCase()}`,
                },
              ]}
            />
            <Card>
              <CardHeader
                title={m.cr_runs_title()}
                subtitle={m.cr_runs_subtitle()}
              />
              <Show
                when={detail.data.runs.length > 0}
                fallback={<EmptyState title={m.usage_none()} />}
              >
                <RunList runs={detail.data.runs} />
              </Show>
            </Card>
            <Card>
              <CardHeader
                title={m.models_title()}
                subtitle={m.cr_models_subtitle()}
              />
              <ModelCostView
                by="model"
                rows={detail.data.models}
                pairs={detail.data.pairs}
              />
            </Card>
          </div>
        </Loading>
      </Errored>
    </Page>
  );
}
