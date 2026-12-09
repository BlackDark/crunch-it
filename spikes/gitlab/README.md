# GitLab spikes

Evidence for `docs/gitlab-behaviour.md` (#15). Each `*.spike.ts` file creates its own group and project on the GitLab CE container from `compose.yaml`, probes one area of the REST API and appends what it saw to `out/<file>.jsonl` (ignored by git). `webhooks.spike.ts` and `reviewers.spike.ts` also rewrite the webhook fixtures in `apps/server/src/test-support/gitlab/fixtures/`.

The spikes are not part of `mise run check` or `mise run test:gitlab`. Run them with the container up:

```sh
docker compose --profile gitlab up --detach --wait --wait-timeout 900 gitlab
bun --bun vitest run --config spikes/gitlab/vitest.config.ts            # all spikes
bun --bun vitest run --config spikes/gitlab/vitest.config.ts webhooks   # one spike
docker compose --profile gitlab rm --stop --force --volumes gitlab
```

`publishing.spike.ts` reads suggestions through `gitlab-rails runner`, so it needs the container from `compose.yaml`, not any GitLab instance.
