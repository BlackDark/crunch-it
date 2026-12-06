# Deployment and Run execution options

Where the cost really is: an LLM call takes seconds to minutes and costs money. A Node process start takes a fraction of a second. Cloning and fetching a large Project can take longer than starting a process. So spend effort on the repo cache, incremental Reviews and prompt caching first, not on process pooling.

## How a Run executes

| Option | What it is | Good | Bad |
| --- | --- | --- | --- |
| A. Runner container in the worker pod (first version) | A sidecar container with its own non-root user receives one Run at a time from the worker. | Works under the `restricted` Pod Security Standard. No elevated rights for the worker. Cheap. Reuses the pod's repo cache. | One Run at a time per pod; more concurrency means more pods. |
| A0. Plain child process (development only) | Worker spawns pi directly. | Simple local runs. | No isolation. Refuses to start in production mode. |
| B. Warm pool of pi processes over RPC | Long-lived `pi --mode rpc` processes reused across Runs. | Saves startup time. | State leaks between Runs. Memory stays resident. Saves little against LLM latency. |
| C. Kubernetes Job per Run | A pod per Run. | Strong isolation. Per-Run resource limits. | Pod start, image pull and a cold clone per Run. |
| D. Micro-VM per Run | pi's Gondolin extension pattern. | Strongest isolation. | Operationally heavy. Needs KVM. |

Start with A. Move to C if the threat model demands it. B and D are not planned.

Switching users with `setuid` from inside the worker would need `CAP_SETUID` and a root worker, which `restricted` pods forbid and which makes the credential-holding process more powerful. A sidecar avoids that, and it avoids sharing one UID between concurrent Runs.

## Hardening required for option A

- The runner container has its own non-root UID, no service account token, a read-only root filesystem, and only these mounts: a per-Run directory shared with the worker, and the profile (read-only). It cannot see the repo cache, other Projects' files or the worker's environment.
- The model key is a secret mounted only into the runner container. The Run's environment adds `PI_OFFLINE`, `PI_CODING_AGENT_DIR` and what a profile package needs.
- The worker prepares the per-Run directory: an export of the head commit with no `.git` data, the diff, thread data, open Findings, config, and the Context Ref's `AGENTS.md` and skills. Hooks, filters, LFS and submodules never run, and the worker fetches every blob it needs under the per-project lock, so the runner never triggers a lazy fetch. Attributes such as `export-ignore` must not hide files from the agent.
- Forge credentials reach `git` through environment variables (`GIT_CONFIG_COUNT` with `GIT_CONFIG_KEY_0` and `GIT_CONFIG_VALUE_0` for the header) or an askpass helper. Never on the command line, where other users can read it through `/proc/<pid>/cmdline`, and never in a clone's config.
- `read`, `grep`, `find` and `ls` are replaced by tools that reject paths whose real path leaves the per-Run directory, including symlinks.
- Reply and ask Runs run in the same runner, with the same limits.

## How the worker and the runner talk

JSON lines over a Unix socket in the shared per-Run directory, with a versioned schema in `packages/core`.

- Worker to runner: run kind, a snapshot path, config, caps.
- Runner to worker: a `usage` event after every model message (role, model, input, output, cached tokens), `submit_finding`, `resolve_finding`, reply text per discussion id for reply Runs, a stop reason (`budget_exceeded`, `cancelled`, `error`) and a final message.
- Because usage streams per message, a Run killed by a cap, a cancel or an OOM still has its cost recorded.

## Roles

One image, a role switch: `api` (webhooks), `worker` (Runs), `builder` (Pi Profile builds, the only role with egress to npm and GitHub), or `all` for development.

## Resource efficiency rules

- One bare partial clone per Project per pod; a throwaway per-Run directory, removed on exit. A startup and timer sweep removes directories left by crashed pods.
- Concurrency per pod is one Run in option A; scale with replicas. One active Run per Change Request across pods, enforced by the lease in `docs/data-model.md`.
- Incremental Reviews keep prompts small. A cached system prompt and repo guidance prefix lets providers reuse their prompt cache.
- Pod and container memory limits sized for one Run.
- Size, token and cost caps per Run abort work early instead of finishing it.
- Cache cleanup by age and total size runs on a timer, never during a Run.

## Network policy

Egress from worker pods allows only the model endpoint, the Forge, and the hosts a profile package needs. The runner container shares the pod's policy, since Kubernetes applies it per pod. If a profile needs wide egress, such as `fetch_content` on port 443, treat that as a host decision with a known exfiltration cost.
