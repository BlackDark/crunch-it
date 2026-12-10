# Contributing

Repo conventions and CI presets: [agent-presets](https://github.com/BlackDark/agent-presets). Domain language: [GLOSSARY.md](GLOSSARY.md); decisions: [docs/adr/](docs/adr/).

Requires [mise](https://mise.jdx.dev) and Docker.

```bash
git clone https://github.com/BlackDark/crunch-it && cd crunch-it
mise install && bun install
mise run check
```

`mise run web:demo` serves the web app on seeded data with a fake GitLab sign-in at http://localhost:8090; `mise run web:dev` adds hot reload.

`mise run test:gitlab` runs the adapter and end-to-end tests against a GitLab CE container and needs about 3 GB of memory. CI runs it on the release PR; for a change to what crunch-it sends to or reads from GitLab, start it on your PR with a manual CI run instead of locally. More in [docs/testing.md](docs/testing.md).

Issues and PRs are welcome; run `mise run check` first.

