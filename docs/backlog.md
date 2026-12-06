# Backlog

Topics deferred on purpose. Each says why it waits.

- **Prepare step** (install deps so the agent can resolve types and definitions): never run install scripts from MR code. If added, it is configured from the context ref, runs in the sandbox, has no secrets, and is off by default.
- **Frontend** (`apps/web`): Vite SPA with TanStack Router and Query on the typed Hono client. Waits until the review loop works.
- **Further forges** (GitHub, Gitea): the adapter interface is designed for them from day one; the implementations wait.
- **Cost display**: per-Run token usage and a host-owned price table. Needs a spike on what pi reports per call.
- **Cross-project context**: the agent may need to read other Projects. A scoped, read-only token stays in the worker and the agent gets a mediated tool such as `read_other_project_file` (see ADR 0002). Needs an allow-list of readable Projects.
- **Fix proposals**: when a user ticks a checkbox on a Finding or runs a command, the agent proposes a patch as a committable suggestion or a branch. Needs a write-capable token held only by the worker, off by default, and a rule for who may trigger it.
- **Per-request model choice**: setup-level model config comes first; per-project override is a thin layer on top.
