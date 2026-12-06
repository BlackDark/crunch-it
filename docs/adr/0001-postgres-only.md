# PostgreSQL is the only database, and the queue

State, the job queue, per-Change-Request leases and built Pi Profiles live in PostgreSQL. SQLite is not supported: Drizzle needs a separate schema per dialect, and the service must run as several replicas on Kubernetes, which SQLite cannot serve. We also do not use a queue library such as pg-boss: its singleton, retry and expiry semantics collide with our coalescing windows, lease, cancellation and Run-level retry rules, so scheduling is plain SQL (`docs/data-model.md`). Repo caches stay local to each replica and are disposable.
