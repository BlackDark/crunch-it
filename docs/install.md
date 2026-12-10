# Install

## Image

Each release publishes a multi-arch image to `ghcr.io/blackdark/crunch-it`, which runs one of the roles `api`, `worker`, `runner`, `builder` or `all`. Each image carries a signed build provenance attestation; check it before you deploy:

```bash
gh attestation verify oci://ghcr.io/blackdark/crunch-it:<version> --repo BlackDark/crunch-it \
  --signer-workflow BlackDark/crunch-it/.github/workflows/release.yml
```

## From source

```bash
git clone https://github.com/BlackDark/crunch-it && cd crunch-it
mise install && bun install
mise run db:up
CRUNCH_IT_MODE=development DATABASE_URL=postgres://crunch:crunch@127.0.0.1:55432/crunch \
  bun apps/server/src/main.ts all
```

That starts every role in one process on port 8080. Runs need a model, so set `models` or `scenarioFile` in the host config. Host settings, onboarding a GitLab group and the role layout are in [config.md](config.md) and [deployment-options.md](deployment-options.md).

