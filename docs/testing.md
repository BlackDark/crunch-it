# Testing

Durable tests cover boundaries only.

- **Forge adapters**: against a real GitLab CE container. Premium-only behaviour, such as request-changes blocking, is checked by hand on a test instance.
- **Webhooks**: recorded payload fixtures per event.
- **Runs**: a scripted fake model behind an OpenAI-compatible stub server. A scenario file lists the model's replies and tool calls in order, so a Run is deterministic and free.
- **Looking at real output**: the same scenario files drive a Run against a test GitLab to see how Findings, the Status Comment and reviewer states render. Scenario mode is host-only, and the Status Comment says the Review is simulated, so it can never pass for a real one.
