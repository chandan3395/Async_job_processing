# Database boundary

`config.js` validates environment settings. `pool.js` provides one lazy `pg` pool per process, a query helper, and `closePool()` for shutdown. Acquire a client with `getPool().connect()` for transactions and always release it in a finally block. Query errors propagate to callers; idle connection errors log only a sanitized error code.

`health.js` exports a reusable SELECT 1 connectivity check; `check.js` exposes it through `npm run db:check`. API readiness uses this check independently of Redis.

`migrate.js` applies SQL files from `migrations/`; `migrate-cli.js` provides `npm run db:migrate`. The eight tables and additive management fields are documented in `SCHEMA.md`. `transaction.js` wraps client acquisition/commit/rollback/release. Job services and worker execution use parameterized SQL with explicit row/advisory locks. `cleanup.js` deletes bounded batches of expired idempotency keys without deleting histories.
