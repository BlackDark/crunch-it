# Deployment and Run execution options

Where the cost really is: an LLM call takes seconds to minutes and costs money. An engine process start takes a fraction of a second. Cloning and fetching a large Project can take longer than starting a process. So spend effort on the repo cache, incremental Reviews and prompt caching first, not on process pooling.

## How a Run executes

| Option | What it is | Good | Bad |
| --- | --- | --- | --- |
| A. Runner container in the worker pod (first version) | A sidecar container with its own non-root user runs one Run at a time for the worker. | Works under the `restricted` Pod Security Standard. No elevated rights for the worker. Cheap. Reuses the pod's repo cache. | One Run at a time per pod; more concurrency means more pods. |
| A0. Plain child process (development only) | Worker spawns pi directly. | Simple local runs. | No isolation. Refuses to start in production mode. |
| B. Warm pool of pi processes over RPC | Long-lived `pi --mode rpc` processes reused across Runs. | Saves startup time. | State leaks between Runs. Memory stays resident. Saves little against LLM latency. |
| C. Kubernetes Job per Run | A pod per Run. | Strong isolation. Per-Run resource limits. | Pod start, image pull and a cold clone per Run. |
| D. Micro-VM per Run | pi's Gondolin extension pattern. | Strongest isolation. | Operationally heavy. Needs KVM. |

Start with A. Move to C if the threat model demands it. B and D are not planned.

Switching users with `setuid` from inside the worker would need `CAP_SETUID` and a root worker, which `restricted` pods forbid and which makes the credential-holding process more powerful. A sidecar avoids that, and it avoids sharing one UID between concurrent Runs.

## The runner

The runner container runs a small supervisor, not pi itself.

- The supervisor listens on a fixed control socket on an IPC volume shared with the worker. That volume is separate from the Run directories, so the socket exists before any Run does.
- For each Run it starts a fresh child process under the runner's user with an explicit minimal environment (basic POSIX variables, `PI_CODING_AGENT_DIR`, `TMPDIR` and `PI_OFFLINE` pointing into that Run's directory, and only the variables the worker named for this Run), never a copy of its own, so disabled extensions' secrets and other models' keys do not reach the child. It kills the child on a cancel message, on a closed connection, or when a watchdog times out. pi never runs in the supervisor's own process, so extensions, environment and memory cannot carry over between Runs, and a hung extension cannot outlive its Run. The worker cannot signal processes in another container, so the supervisor is the only thing that kills the child.
- The supervisor and the worker agree on a Run through the control socket. Everything else about the Run travels in the Run directory.
- It takes one Run at a time and answers a second connection with an `end` error. It refuses a start message whose Run directory is not directly under its `runDir`.
- It runs with umask `007`, so the socket and everything the engine writes stay usable for the worker through the shared group.
- The socket path is `runnerSocket` and the watchdog `runnerWatchdogSeconds` (`docs/config.md`). `compose.isolation.yaml` is the reference container setup the isolation tests use (`docs/testing.md`).

## The Run directory

Created by the worker on a volume both containers mount, with group access through the pod's `fsGroup` (the containers run as different non-root users and cannot `chown`). Every directory has the setgid bit, so new entries keep the volume's group. The Run directory itself and `repo/`, `context/` and `snapshot/` are `2750`, `agent/` and `tmp/` are `2770`, and exported files are `640` (`750` when executable). Each Run directory is named by a random UUID under `runDir` (`docs/config.md`).

| Path | Content | Runner access |
| --- | --- | --- |
| `repo/` | Export of the head commit, no `.git` data | read |
| `context/` | The Context Ref's `AGENTS.md`, and its `.agents/skills/` as `skills/` | read |
| `snapshot/` | Diff, threads, open Findings, config, merge request title and description (marked untrusted) | read, not exposed to agent tools |
| `agent/` | pi's agent directory for this Run (`settings.json`, `models.json`, copies of the profile's agent files) | read and write, not exposed to agent tools |
| `tmp/` | `TMPDIR` | read and write, not exposed to agent tools |

The profile volume (`profileDir`) is mounted read-only into the runner container and read-write only where the worker unpacks it, and the worker removes every write bit from an unpacked profile. The runner's root filesystem is read-only.

## Hardening required for option A

- The runner container has its own non-root user, no service account token, a read-only root filesystem, and only the Run directory, the IPC volume and the profile mounted. It cannot see the repo cache, other Projects' files or the worker's environment.
- All model keys, and the secrets of non-Forge profile packages, are mounted only into the runner container. The worker passes the names of the variables a Run needs, never values. The worker never calls a model.
- The worker prepares the Run directory. The export has no `.git` data, hooks, filters, LFS or submodules, and `export-ignore` does not hide files (the export reads trees and blobs directly, with `git ls-tree` and `git cat-file --batch`, never `git checkout-index` or `git archive`). Symlinks whose target leaves `repo/`, or points nowhere, are skipped, and every symlink is skipped in `context/`, because pi's loader reads those files directly and a link to `/proc/self/environ` would put the runner's keys into the prompt. The worker fetches every blob it needs under the per-project lock, with credentials in the environment of the command that fetches, so the runner never triggers a lazy fetch and a partial clone never makes an unauthenticated blob request. Those blobs are the head tree, the Context Ref's files, and the old side of the diffs from the base and the last reviewed commit to the head. Every `git` command runs with a minimal environment: no global or system config, hooks pointed at `/dev/null`, no credential helper, and `GIT_NO_LAZY_FETCH=1`, so only an explicit fetch talks to the Forge.
- Forge credentials reach `git` through environment variables (`GIT_CONFIG_COUNT` with `GIT_CONFIG_KEY_0` and `GIT_CONFIG_VALUE_0` for a header scoped to the Forge's origin, `http.<forge-origin>.extraHeader`, never the unscoped form, so a redirect cannot carry the token to another host) or an askpass helper. Never on the command line, where other users can read it through `/proc/<pid>/cmdline`, and never in a clone's config.
- Agent tools are confined. `grep`, `ast_search`, `find` and `ls` work on `repo/` only. `read` accepts paths whose real path is inside `repo/`, `context/skills/` or a skill root of the active profile (each loaded skill's `baseDir`, `docs/pi-profile.md`), and nothing else, so a prompt-injected agent cannot read `agent/`, `tmp/` or `snapshot/`. pi's built-in versions accept absolute paths and `..` with no containment, so they are replaced.
- Reply Runs run in the same runner, with the same limits. Their `tools` allowlist holds the confined read tools, `get_diff`, `list_threads` and web tools if the profile allows them, never `submit_finding`, `resolve_finding`, `list_changed_files` or `submit_reviewer_guide`.
- The runner never connects to Postgres and holds no `DATABASE_URL`. It starts only its control socket and a liveness probe.

## How the worker and the runner talk

JSON lines over the control socket, with a versioned schema in `packages/core` (`run-protocol.ts`). In development (option A0) the worker spawns the engine (`apps/server/src/engine/main.ts`) as a child process and speaks the same protocol over pipes: the start message on stdin and events on file descriptor 3, so whatever pi or an extension prints on stdout cannot pass for an event. The worker refuses to run the engine this way in production mode and speaks to the runner when `runnerSocket` is set. An abort of the Run's lease kills the child, or sends `cancel` to the runner.

- Worker to runner: one `start` message with the run kind (review, full review, reply), the Run directory, the `review` and `summary` models (endpoint, model id and the name of the key's environment variable), caps on turns and tokens, the profile's package directories, global `AGENTS.md` and agent files, the web tools the Run's config allows, the discussion ids a reply Run answers, and whether the Run is simulated.
- Worker to runner, after `start`: an optional `cancel` message. Closing the connection cancels too. The supervisor ends a Run the watchdog kills with an `end` event (`error`).
- Runner to worker: a `usage` event after every model message (role, model, uncached input, output, cached tokens, cache writes, total tokens; the worker prices it), a `finding` per accepted `submit_finding` call, a `resolution` per `resolve_finding` call, a `reply` per discussion id for reply Runs, the `walkthrough` or `walkthrough_failed`, a `guide` per accepted `submit_reviewer_guide` call (the last one counts), and an `end` event with a stop reason (`completed`, `budget_exceeded`, `error`) and a final message. The worker reports `cancelled` itself, because a cancelled engine is killed before it can say so.
- The engine writes `agent/settings.json` (pi's retry and cache warming off) and `agent/models.json`, whose `apiKey` entries name environment variables (`"$NAME"`). The child's environment holds only `PATH`, `HOME` and `TMPDIR` (both `tmp/`), `PI_CODING_AGENT_DIR` (`agent/`), `PI_OFFLINE=1`, `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0` and the named key variables. Bun's transpiler cache would otherwise land under `HOME` with directories the worker's group cannot write, so the worker could not delete the Run directory.
- `snapshot/snapshot.json` holds the diff per file, the threads, the open Findings, every changed file of the whole merge request with its added and removed lines, the effective config and the merge request title and description, which the review prompt wraps as untrusted data. Only `get_diff`, `list_threads`, `list_changed_files` and `submit_reviewer_guide` read it.
- `submit_finding` rejects a suggestion on the `old` side or longer than the config's `suggestionMaxLines`. `resolve_finding` accepts only an open Finding whose file the diff touches. `submit_reviewer_guide` takes only the rows the config turns on, each required, and only distinct focus files that the whole change touches; focus files are not asked when every changed file is ignored. The engine offers it and `list_changed_files` only when at least one row is asked.
- The confined `grep` and `find` run pi's ripgrep and fd binaries. With `PI_OFFLINE` set pi does not download them, so the image ships both, with `git`.
- The walkthrough is a second phase of the review Run, using the `summary` role, before the Run moves to `publishing`. If it fails, the Review publishes without one.
- Because usage streams per message, a Run killed by a cap, a cancel or an OOM still has its cost recorded.

## Roles

One image, a role switch: `api` (webhooks), `worker` (scheduling, repo cache, publishing), `runner` (the supervisor, no database), `builder` (Pi Profile builds, the only role with egress to npm and GitHub), or `all` for development, which also runs the builder and where the runner is a plain child process. Which settings each role needs: `api` the database and the webhook secrets, plus, when a Forge has `oauth` for the web app, `authSecret`, the OAuth client secret and the Bot User and `discoveryCredential` tokens, which it uses to read which Projects a user may see and a Project's settings files; `worker` the database, the Forge credentials and the webhook master secret (it owns onboarding and webhook reconciliation), and no model keys; `runner` only model and extension keys, with no database, Forge or webhook secrets; `builder` only the database; `all` everything. Migrations run through an explicit `crunch-it migrate` command under a Postgres advisory lock (as a Kubernetes init Job or a deploy step), and automatically only in `all`, so rolling replicas never race on DDL.

The image starts a role from its first argument (`crunch-it api`, `crunch-it runner`, ...). Each role answers `GET /health`; roles with a database also report whether Postgres answers, and they refuse to start when it does not. In production mode the runner refuses to start with a `DATABASE_URL` (`docs/config.md`). With `metricsPort` set, `api` and `all` also serve `GET /metrics` on that separate port, so the webhook port can be exposed without the metrics; point Prometheus at one stable pod, not at a load-balanced Service or at every pod (`docs/config.md`, Metrics). On `SIGTERM` a role answers the requests in flight before it exits, because GitLab does not send a failed webhook again; the worker's part is in `docs/data-model.md`.

| Role | Default port | Database |
| --- | --- | --- |
| `api` | 8080 | required |
| `worker` | 8081 | required |
| `runner` | 8082 | rejected in production mode |
| `builder` | 8083 | required |
| `all` | 8080 | required, migrates at start |

## Resource efficiency rules

- One bare partial clone per Project per pod; a throwaway Run directory, removed on exit. A startup and timer sweep removes directories left by crashed pods.
- Concurrency per pod is one Run in option A; scale with replicas. One active Run per Change Request across pods, enforced by the lease in `docs/data-model.md`.
- Incremental Reviews keep prompts small. A cached system prompt and repo guidance prefix lets providers reuse their prompt cache.
- Pod and container memory limits sized for one Run.
- Size, token and cost caps per Run abort work early instead of finishing it.
- Cache cleanup by age and total size runs at worker start and then on a timer (`repoCacheSweepMinutes`). It never removes a clone that a Run is preparing or holds, so deleting the cache only slows the next Run, which clones again.

## Network policy

Egress from worker pods allows only Postgres, DNS, the model endpoint, the Forge, and the hosts a profile package needs. The runner container shares the pod's policy, since Kubernetes applies it per pod, and the pod's network namespace. In option A the runner can therefore reach the Forge, Postgres and the worker's localhost ports, and it is kept harmless by holding no credentials for them, not by the network. Option C closes that gap. Any worker listener on localhost serves read-only health data, and the worker and the runner use different default health ports because they share one network namespace in option A. `api` pods need the Forge only when they serve web sign-in, for the OAuth code exchange and the membership reads. Only builder pods need egress to the npm registry and GitHub (or whichever Git hosts the spec pins); workers download built profiles from Postgres. The builder runs its pi smoke test in a child process with a minimal environment: no `DATABASE_URL`, `PI_OFFLINE=1`. If a profile needs wide egress, such as `fetch_content` on port 443, treat that as a host decision with a known exfiltration cost. The first release documents the egress it needs; shipping manifests waits (`docs/backlog.md`).
