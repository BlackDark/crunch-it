# PostgreSQL is the only database

State, the job queue and per-Change-Request locks live in PostgreSQL. SQLite is not supported: Drizzle needs a separate schema per dialect, and the service must run as several replicas on Kubernetes, which SQLite cannot serve. Repo caches stay local to each replica and are disposable.
