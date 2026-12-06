# The agent holds no Forge credentials and cannot write to the Forge

pi runs in a child process that gets only the model API key. It reads its worktree and calls our custom tools (`get_diff`, `list_threads`, `submit_finding`, `resolve_finding`). The worker owns every Forge call.

A prompt injection in a Change Request can still shape Findings, and through them the worker's Verdict, approval and thread decisions. So those decisions are policy, not trust:

- Approval is off by default. It never applies to Change Requests from forks or from authors below Developer role.
- Text the model wrote is sanitised before it reaches the Forge, so GitLab quick actions such as `/approve` or `/merge` on a line of their own never run from model output.
- The child can read only its worktree. pi's built-in `read`, `grep`, `find` and `ls` accept absolute paths and `..` with no containment (checked in pi's source), so they are replaced by versions that reject any path whose real path leaves the worktree. The child also runs as a separate unprivileged user, with no Kubernetes service account token and no access to other Projects' caches.
- Forge tokens never sit in a clone's git config. The worker passes them per command.

Features that need more access to a Forge, such as cross-project context, add worker-mediated tools, never a token inside the agent. A Pi Profile extension may need credentials for a non-Forge service, such as a search key, and egress to its host; the Run environment may carry those, never Forge credentials (`docs/pi-profile.md`).
