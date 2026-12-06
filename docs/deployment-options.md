# Deployment and Run execution options

Where the cost really is: an LLM call takes seconds to minutes and costs money. A Node process start takes a fraction of a second. Cloning and fetching a large Project can take longer than starting a process. So spend effort on the repo cache, incremental Reviews and prompt caching first, not on process pooling.

## How a Run executes

| Option | What it is | Good | Bad |
| --- | --- | --- | --- |
| A. Child process in the worker pod (first version) | Worker spawns one pi process per Run with a scrubbed environment. | Simple. Cheap. Cancel is a signal. Reuses the pod's repo cache. | Isolation is process-level. A kernel or runtime escape reaches the pod. |
| B. Warm pool of pi processes over RPC | Long-lived `pi --mode rpc` processes reused across Runs. | Saves startup time. | State leaks between Runs. Memory stays resident. Saves little against LLM latency. |
| C. Kubernetes Job per Run | A pod per Run. | Strong isolation. Per-Run resource limits. | Pod start, image pull and a cold clone per Run. Needs cache on a shared volume. |
| D. Micro-VM per Run | pi's Gondolin extension pattern. | Strongest isolation. | Operationally heavy. Needs KVM. |

Start with A. Move to C if the threat model demands it. B and D are not planned.

## Resource efficiency rules

- One bare partial clone per Project per pod; a throwaway worktree per Run, removed on exit.
- Concurrency cap per pod (configurable). One active Run per Change Request across pods, enforced by a Postgres advisory lock.
- Incremental Reviews keep prompts small. A cached system prompt and repo guidance prefix lets providers reuse their prompt cache.
- Pod memory limit sized from the concurrency cap; each Run process gets its own limit.
- Size cap, token cap and cost cap per Run abort work early instead of finishing it.
- Cache cleanup by age and total size runs on a timer, never during a Run.

## Network policy

Egress from the worker allows only the model endpoint, the Forge, and optionally the web research tool's backend. Run children inherit the same policy.
