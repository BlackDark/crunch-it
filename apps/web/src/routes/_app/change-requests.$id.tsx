import { useQuery } from "@tanstack/solid-query";
import { createFileRoute } from "@tanstack/solid-router";
import { ExternalLink } from "lucide";
import { Errored, Loading, Show } from "solid-js";
import { useShowAuthors } from "../../components/author-filter.tsx";
import { DetailError } from "../../components/detail.tsx";
import { Icon } from "../../components/icon.tsx";
import { ModelCostView } from "../../components/model-costs.tsx";
import { BackLink, Page, PageHeader } from "../../components/page.tsx";
import { ProjectLink } from "../../components/project-path.tsx";
import { RunList } from "../../components/run-list.tsx";
import { ChangeRequestStateBadge } from "../../components/run-state.tsx";
import { Stat, Stats } from "../../components/stat.tsx";
import { EmptyLine } from "../../components/states.tsx";
import { buttonVariants } from "../../components/ui/button.tsx";
import { Card, CardHeader } from "../../components/ui/card.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { changeRequestQuery } from "../../lib/api.ts";
import { cost, count, usdHeadline } from "../../lib/format.ts";
import { useRetry } from "../../lib/retry.ts";
import { m } from "../../paraglide/messages.js";

export const Route = createFileRoute("/_app/change-requests/$id")({
  component: ChangeRequestPage,
});

function ChangeRequestPage() {
  const retry = useRetry();
  const params = Route.useParams();
  const detail = useQuery(() => changeRequestQuery(Number(params().id)));
  const showAuthors = useShowAuthors();
  const author = () =>
    showAuthors() && "author" in detail.data
      ? (detail.data.author ?? null)
      : undefined;
  return (
    <Page>
      <Errored
        fallback={(error, reset) => (
          <>
            <BackLink to="/change-requests" class="mb-4">
              {m.cr_title()}
            </BackLink>
            <DetailError
              error={error()}
              retry={() => retry(reset)}
              notFound={m.cr_not_found()}
            />
          </>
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
            back={<BackLink to="/change-requests">{m.cr_title()}</BackLink>}
            title={
              <>
                <span class="mr-2 font-mono font-medium text-ink-3">
                  !{detail.data.iid}
                </span>
                <Show
                  when={detail.data.title}
                  fallback={
                    <span class="font-normal italic text-ink-3">
                      {m.untitled()}
                    </span>
                  }
                >
                  {detail.data.title}
                </Show>
              </>
            }
            badge={<ChangeRequestStateBadge state={detail.data.state} />}
            subtitle={
              <span class="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                <ProjectLink
                  id={detail.data.project.id}
                  path={detail.data.project.path}
                />
                <Show when={author() !== undefined}>
                  <span aria-hidden="true">·</span>
                  <span>{author() ? `@${author()}` : m.author_unknown()}</span>
                </Show>
              </span>
            }
          >
            <a
              href={detail.data.forgeUrl}
              target="_blank"
              rel="noreferrer"
              class={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              {m.forge_open()}
              <Icon icon={ExternalLink} class="size-3.5" />
            </a>
          </PageHeader>
          <div class="grid grid-cols-1 gap-4 lg:gap-6">
            <Stats class="lg:grid-cols-3">
              <Stat
                label={m.cr_total_cost()}
                value={cost(
                  detail.data.totalCost,
                  detail.data.totalIsLowerBound,
                  usdHeadline,
                )}
              />
              <Stat
                label={m.col_runs()}
                value={count(detail.data.runs.length)}
              />
              <Stat
                label={m.cr_findings()}
                value={count(
                  detail.data.findings.open +
                    detail.data.findings.fixed +
                    detail.data.findings.dismissed,
                )}
                note={findingStates(detail.data.findings)}
                class="max-lg:col-span-2"
              />
            </Stats>
            <Card>
              <CardHeader
                title={m.cr_runs_title()}
                subtitle={
                  detail.data.runs.length > 0 ? m.cr_runs_subtitle() : undefined
                }
              />
              <Show
                when={detail.data.runs.length > 0}
                fallback={<EmptyLine>{m.cr_runs_none()}</EmptyLine>}
              >
                <RunList runs={detail.data.runs} />
              </Show>
            </Card>
            <Card>
              <CardHeader
                title={m.models_title()}
                subtitle={
                  detail.data.models.length > 0
                    ? m.cr_models_subtitle()
                    : undefined
                }
              />
              <ModelCostView
                by="model"
                rows={detail.data.models}
                pairs={detail.data.pairs}
                empty={m.cr_models_none()}
              />
            </Card>
          </div>
        </Loading>
      </Errored>
    </Page>
  );
}

/** "2 open · 1 dismissed": only the states some Finding is in. */
const findingStates = (findings: {
  open: number;
  fixed: number;
  dismissed: number;
}) =>
  [
    findings.open > 0 && m.findings_open({ n: count(findings.open) }),
    findings.fixed > 0 && m.findings_fixed({ n: count(findings.fixed) }),
    findings.dismissed > 0 &&
      m.findings_dismissed({ n: count(findings.dismissed) }),
  ]
    .filter(Boolean)
    .join(" · ") || undefined;
