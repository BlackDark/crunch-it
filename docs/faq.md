# FAQ

## Does it work with GitHub or Gitea?

No. GitLab is the only Forge today. The adapter interface is built for more; see [the backlog](backlog.md).

## Does it need GitLab Premium?

No. It is tested against GitLab CE. Several reviewers on one merge request and merge blocking by requested changes depend on the tier; [gitlab-behaviour.md](gitlab-behaviour.md) lists what was verified where.

## Which models can it use?

Any OpenAI-compatible endpoint, or a provider that pi knows by name, such as DeepSeek. The key's environment variable is named in the host config and mounted only into the runner.

## Can I try it without paying for a model?

In development mode a scenario file replays scripted model answers, and every Review is marked as simulated. The test suite uses the same mechanism.

## Can the agent see my GitLab token?

No. The worker holds all Forge credentials and publishes the result. The agent receives files, a diff and tools for reading them, nothing else.

