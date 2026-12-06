# Testing

Durable tests cover boundaries only.

- **`mise run check`**: fast. Unit tests, Postgres integration tests and tests of the Forge adapter against recorded or stubbed responses. This is the gate every commit and CI run passes.
- **`mise run test:gitlab`**: a separate CI job. It starts a real GitLab CE container (large image, several GB of memory, a few minutes to boot), runs the adapter and end-to-end tests, and runs on a sized runner, not on every push.
- **Premium-only behaviour**, such as request-changes blocking, cannot run on CE. It is covered by contract tests on the adapter and by a manual release checklist against a Premium test instance.
- **Webhooks**: recorded payload fixtures per event.
- **Runs**: a scripted fake model behind an OpenAI-compatible stub server. A scenario file lists the model's replies and tool calls in order, so a Run is deterministic and free.
- **Looking at real output**: the same scenario files drive a Run against a test GitLab to see how Findings, the Status Comment and reviewer states render. Scenario mode is host-only, and the Status Comment says the Review is simulated, so it can never pass for a real one.
- **Isolation**: a test that a Run's child cannot read paths outside its worktree (absolute path, `..`, symlink) and cannot see forge tokens in its environment.
