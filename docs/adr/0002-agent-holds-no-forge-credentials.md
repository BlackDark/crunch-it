# The agent holds no Forge credentials and cannot write to the Forge

pi runs in a runner container that gets only the model API key. It reads its per-Run directory and calls our custom tools (`get_diff`, `list_threads`, `submit_finding`, `resolve_finding`). The worker owns every Forge call.

A prompt injection in a Change Request can still shape Findings, and through them the worker's Verdict, approval and thread decisions. So those decisions are policy, not trust:

- Approval is off by default. It never applies to Change Requests from forks or from authors below Developer role.
- Every string the model wrote is sanitised before it reaches the Forge: Findings, suggestions, the walkthrough and thread replies. GitLab runs quick actions such as `/approve` and `/merge` in notes, including draft notes, and skips them only inside balanced code fences. Outside fences the adapter neutralises lines that start with a quick action. Suggestion blocks use a fence longer than any backtick run in their content, so content cannot close the block and leak a quick action. The same pass strips HTML comments and `crunch-it:` strings, which are our hidden markers (`docs/data-model.md`), so model text cannot forge one.
- The runner can read only its per-Run directory. pi's built-in `read`, `grep`, `find` and `ls` accept absolute paths and `..` with no containment (checked in pi's source), so they are replaced by versions that reject any path whose real path leaves that directory. The runner is a separate container with a non-root user, no service account token and no access to the repo cache or other Projects (`docs/deployment-options.md`).
- Forge tokens never sit in a clone's git config or on a command line. The worker passes them to `git` through environment variables.

Features that need more access to a Forge, such as cross-project context, add worker-mediated tools, never a token inside the agent. A Pi Profile extension may need credentials for a non-Forge service, such as a search key, and egress to its host; the Run environment may carry those, never Forge credentials (`docs/pi-profile.md`).
