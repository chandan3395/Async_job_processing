# SQL migrations

`20261207010000_core_schema.sql` creates the eight core application tables. See `../SCHEMA.md` for relationships and constraints. Add future files named `YYYYMMDDHHmmss_lowercase_name.sql`; files execute in filename order.

Run `npm run db:migrate` explicitly. All pending files and tracking writes run in one transaction under an advisory lock. A failure rolls back that uncommitted batch; there is no down migration or destructive rollback command. Never add BEGIN, COMMIT, ROLLBACK, nontransactional operations (such as CREATE INDEX CONCURRENTLY), or external side effects to migration files.

Applied files are immutable: SHA-256 checksums detect edits or missing files. Add a new migration for subsequent changes; do not delete or edit applied migrations. Only `public.schema_migrations` is created by the runner itself.
