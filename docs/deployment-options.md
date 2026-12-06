# Deployment and Run execution options

Where the cost really is: an LLM call takes seconds to minutes and costs money. A Node process start takes a fraction of a second. Cloning and fetching a large Project can take longer than starting a process. So spend effort on the repo cache, incremental Reviews and prompt caching first, not on process pooling.

## How a Run executes

| Option | What it is | Good | Bad |
| --- | --- | --- | --- |
| A. Child process in the worker pod (first version) | Worker spawns one pi process per Run. | Simple. Cheap. Cancel is a signal. Reuses the pod's repo cache. | Isolation is process-level, so it needs the hardening below. |
| B. Warm pool of pi processes over RPC | Long-lived `pi --mode rpc` processes reused across Runs. | Saves startup time. | State leaks between Runs. Memory stays resident. Saves little against LLM latency. |
| C. Kubernetes Job per Run | A pod per Run. | Strong isolation. Per-Run resource limits. | Pod start, image pull and a cold clone per Run. Needs cache on a shared volume. |
| D. Micro-VM per Run | pi's Gondolin extension pattern. | Strongest isolation. | Operationally heavy. Needs KVM. |

Start with A, hardened. Move to C if the threat model demands it. B and D are not planned.

## Hardening required for option A

pi's file tools have no path containment, and the child shares the pod. So:

- The child runs as a separate unprivileged user. Its only readable files are its worktree and the profile. It cannot read the worker's environment or other Projects' caches.
- Worker pods set `automountServiceAccountToken: false`.
- The environment is scrubbed to the model key, `PI_OFFLINE`, `PI_CODING_AGENT_DIR` and what a profile package needs.
- `read`, `grep`, `find` and `ls` are replaced by tools that reject paths whose real path leaves the worktree, including symlinks.
- The worker computes diffs and reads Context Ref files itself, under the per-project fetch lock, and hands the child a read-only snapshot. The child never triggers a lazy fetch from a partial clone.
- Worktrees are created with hooks, fsmonitor, LFS filters and file-protocol submodules switched off.

## How the worker and the child talk

JSON lines over the child's stdio. The worker sends the snapshot (diff, threads, open Findings, config). The child sends `submit_finding` and `resolve_finding` calls and a final message. The protocol is versioned and has its own schema in `packages/core`.

## Roles

One image, a role switch: `api` (webhooks), `worker` (Runs), `builder` (Pi Profile builds, the only role with egress to npm and GitHub), or `all` for development.

## Resource efficiency rules

- One bare partial clone per Project per pod; a throwaway worktree per Run, removed on exit.
- Concurrency cap per pod (configurable). One active Run per Change Request across pods, enforced by the lease in `docs/data-model.md`.
- Incremental Reviews keep prompts small. A cached system prompt and repo guidance prefix lets providers reuse their prompt cache.
- Pod memory limit sized from the concurrency cap; each Run process gets its own limit.
- Size, token and cost caps per Run abort work early instead of finishing it.
- Cache cleanup by age and total size runs on a timer, never during a Run.

## Network policy

Egress from workers allows only the model endpoint, the Forge, and the hosts a profile package needs. Run children share the worker pod's policy, since Kubernetes applies it per pod. If a profile needs wide egress, such as `fetch_content` on port 443, treat that as a host decision with a known exfiltration cost.
