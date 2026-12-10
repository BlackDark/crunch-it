# Backlog

Topics deferred on purpose. Each says why it waits.

- **Prepare step** (install deps so the agent can resolve types and definitions): never run install scripts from MR code. If added, it is configured from the context ref, runs in the sandbox, has no secrets, and is off by default.
- **Web app, next steps** (`apps/web`, ADR 0007): browser tests. They wait for a first user asking for it.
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
- **Model check at start** (#81): send one minimal request per configured role when a worker starts and report it on `/health`, so a rejected endpoint shows before the first Run. The models reach the runner only with each Run, so the check belongs in the worker, and it spends tokens on every pod start. A rejected request already ends the first Run after one attempt, or two when a fallback model on another endpoint or key exists, and names the hop; the check waits until that is not enough.
- **Search tool for Learnings**: the first version puts every active Learning into the prompt up to a host cap. A tool the agent calls to look Learnings up scales further, but the agent may never call it.
- **Group Learnings by comment**: group Learnings are created through the CLI and the web app. Creating them by comment needs a check of the commenter's group Maintainer role, and lets a comment in one Project change Reviews in its sibling Projects.
- **Replay evaluation**: rerun stored events of past Change Requests with a new model, prompt or Pi Profile and compare the Findings with the ones published, before rolling the change out. Large; waits until model or prompt changes cause regressions.
- **Fix proposals as a stacked Change Request**: the fix command (#49) commits to the source branch. A separate Change Request on top of it waits for a team that wants to review fixes before they land.
- **Run transcript**: record the model's text and its tool calls per Run, without the file contents the tools return, so a Maintainer can follow a Run live and see later why it raised a Finding. Visible to Maintainers and admins only, deleted after 30 days by default, with a host setting to change that or turn it off. Waits because it grows the database with every Run and needs new engine events; the Runs page comes first.
- **Cancel and rerun a Run from the web app**: for Maintainers. Waits until the read-only Runs page exists; it needs its own permission checks.
- **Queue order**: let replies start before Reviews, and share workers fairly between Projects. Today due Runs start by earliest due time, after resumed and retried ones. Waits until the Runs page shows that long waits happen.
- **Editing settings in the web app**: the review settings and host config are changed in files (`docs/config.md`, Layers); the Pi Profile has its own CLI. An editable layer in Postgres has to settle whether the file or the web app wins, and its changes skip review in Git. Waits for a setting that people need to change without a commit.
