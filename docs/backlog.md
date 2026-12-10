# Backlog

Topics deferred on purpose. Each says why it waits.

- **Prepare step** (install deps so the agent can resolve types and definitions): never run install scripts from MR code. If added, it is configured from the context ref, runs in the sandbox, has no secrets, and is off by default.
- **Web app, next steps** (`apps/web`, ADR 0007): changing group Learnings (CLI only now), creating, restoring and promoting Learnings, Finding precision per Project, and browser tests. Each waits for a first user asking for it.
- **More sign-in methods**: GitHub and Gitea sign-in follow their adapters. Reverse-proxy auth (a trusted header from an identity-aware proxy) and personal API tokens for scripts fit as further Better Auth plugins; they wait for a deployment that needs them.
- **Further forges** (GitHub, Gitea): the adapter interface is designed for them from day one; the implementations wait.
- **Cross-project context**: the agent may need to read other Projects. A scoped, read-only token stays in the worker and the agent gets a mediated tool such as `read_other_project_file` (see ADR 0002). Needs an allow-list of readable Projects.
- **Outdated notices and head freshness**: the fork collapses stale failure and skip notices (GitLab cannot minimise comments) and judges head freshness from the diff version's creation time when there is no pipeline. Cosmetic polish; the first release edits one Status Comment instead.
- **Named Pi Profiles per Project**: only if one profile's egress and tool set proves too coarse.
- **Per-Project model choice beyond host limits**: the layers already allow overrides inside host-set limits; anything richer waits for a real need.
- **HTTP admin API for the Pi Profile**: the first version is a CLI. An API needs its own port and credential.
- **Kubernetes Job per Run, or micro-VM**: if the runner container is not enough isolation (`docs/deployment-options.md`).
- **Helm chart and Kubernetes manifests**: the first release ships the image and its roles; manifests, NetworkPolicy and Pod Security settings follow once the runner container layout is proven.
- **Submodule and LFS content in the export**: never exported now, because `.gitmodules` URLs and filters from a merge request are untrusted. Reviewing them would need an explicit allow-list and the worker doing the fetch.
- **Legacy `X-Gitlab-Token` webhook auth**: GitLab 19.x signs webhooks natively, including manual hooks. Add the legacy header only for an instance that cannot.
- **Background webhook key reconciler**: rotation is the `crunch-it webhook sync` command for now.
- **Search tool for Learnings**: the first version puts every active Learning into the prompt up to a host cap. A tool the agent calls to look Learnings up scales further, but the agent may never call it.
- **Group Learnings by comment**: group Learnings are created through the CLI first. Creating them by comment needs a check of the commenter's group Maintainer role, and lets a comment in one Project change Reviews in its sibling Projects.
- **Replay evaluation**: rerun stored events of past Change Requests with a new model, prompt or Pi Profile and compare the Findings with the ones published, before rolling the change out. Large; waits until model or prompt changes cause regressions.
- **Fix proposals as a stacked Change Request**: the fix command (#49) commits to the source branch. A separate Change Request on top of it waits for a team that wants to review fixes before they land.
