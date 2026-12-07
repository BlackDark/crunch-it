# Backlog

Topics deferred on purpose. Each says why it waits.

- **Prepare step** (install deps so the agent can resolve types and definitions): never run install scripts from MR code. If added, it is configured from the context ref, runs in the sandbox, has no secrets, and is off by default.
- **Frontend** (`apps/web`): Vite SPA with TanStack Router and Query on the typed Hono client. Waits until the review loop works.
- **Further forges** (GitHub, Gitea): the adapter interface is designed for them from day one; the implementations wait.
- **Cross-project context**: the agent may need to read other Projects. A scoped, read-only token stays in the worker and the agent gets a mediated tool such as `read_other_project_file` (see ADR 0002). Needs an allow-list of readable Projects.
- **Fix proposals**: when a user ticks a checkbox on a Finding or runs a command, the agent proposes a patch as a committable suggestion or a branch. Needs a write-capable token held only by the worker, off by default, and a rule for who may trigger it.
- **Outdated notices and head freshness**: the fork collapses stale failure and skip notices (GitLab cannot minimise comments) and judges head freshness from the diff version's creation time when there is no pipeline. Cosmetic polish; the first release edits one Status Comment instead.
- **Named Pi Profiles per Project**: only if one profile's egress and tool set proves too coarse.
- **Per-Project model choice beyond host limits**: the layers already allow overrides inside host-set limits; anything richer waits for a real need.
- **HTTP admin API for the Pi Profile**: the first version is a CLI. An API needs its own port and credential.
- **Kubernetes Job per Run, or micro-VM**: if the runner container is not enough isolation (`docs/deployment-options.md`).
- **Helm chart and Kubernetes manifests**: the first release ships the image and its roles; manifests, NetworkPolicy and Pod Security settings follow once the runner container layout is proven.
- **Submodule and LFS content in the export**: never exported now, because `.gitmodules` URLs and filters from a merge request are untrusted. Reviewing them would need an explicit allow-list and the worker doing the fetch.
- **Legacy `X-Gitlab-Token` webhook auth**: GitLab 19.x signs webhooks natively, including manual hooks. Add the legacy header only for an instance that cannot.
- **Background webhook key reconciler**: rotation is the `crunch-it webhook sync` command for now.
