Check database schema and migration changes for:
- Lock hazards: `ALTER TABLE` / `ADD COLUMN ... DEFAULT` / `CREATE INDEX` without `CONCURRENTLY` on large tables, or `NOT NULL` added without a safe backfill/default.
- Backwards compatibility: destructive `DROP COLUMN` / `DROP TABLE` / column renames that break rolling deploys still running the previous app version.
- Data integrity: missing foreign keys, unique constraints, or indexes on newly queried filter/join columns, and schema-vs-migration drift.
