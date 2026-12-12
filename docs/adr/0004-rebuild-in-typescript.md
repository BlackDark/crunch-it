# New TypeScript service instead of extending the PR-Agent fork

The fork (`BlackDark/fork-pr-agent`) already solved GitLab review UX, but PR-Agent is Python, makes one model call per diff chunk, and has no repo-aware agent loop. We build a TypeScript service around pi so the backend and a later frontend share types, treating the fork's commits as the initial behavioural spec. The fork stays in use until the new service matches its GitLab behaviour.
