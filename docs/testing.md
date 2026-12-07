# Testing

Durable tests cover boundaries only.

- **`mise run check`**: fast. Unit tests, Postgres integration tests and tests of the Forge adapter against recorded or stubbed responses. This is the gate every commit and CI run passes.
- **`mise run test:gitlab`**: a separate CI job. It starts a real GitLab CE container (large image, several GB of memory, a few minutes to boot), runs the adapter and end-to-end tests, and runs on a sized runner, not on every push.
- **Premium-only behaviour**, such as request-changes blocking, cannot run on CE. It is covered by contract tests on the adapter and by a manual release checklist against a Premium test instance.
- **Webhooks**: a payload whose `project.id` does not match the project of the URL, and an event for a disabled project, are rejected. Recorded payload fixtures per event, including notes on issues and commits, system notes and note edits, which must store nothing.
- **Runs**: a scripted fake model behind an OpenAI-compatible stub server. A scenario file lists the model's replies and tool calls in order, so a Run is deterministic and free.
- **Looking at real output**: the same scenario files drive a Run against a test GitLab to see how Findings, the Status Comment and reviewer states render. Scenario mode is host-only, and the Status Comment says the Review is simulated, so it can never pass for a real one.
- **Sanitiser**: model text containing `<!-- crunch-it:status -->`, a Finding marker or a reply marker is stripped, and a note is recognised as ours only by the marker on its last line. A Finding message that ends in an unclosed fence followed by a suggestion containing a closing fence and `/approve` does not approve. Quick actions on a line of their own are neutralised, a suggestion containing a code fence cannot close its block, and `// comment` or `/etc/hosts` inside code survives unchanged.
- **Isolation**: runs in `mise run test:isolation`, which needs containers. The runner container cannot read paths outside its per-Run directory (absolute path, `..`, symlink, including a symlink in `context/`), holds no `DATABASE_URL`, and its child process environment holds only the variables named for the Run, cannot see forge tokens in its environment, and cannot read the repo cache or the service account token.
