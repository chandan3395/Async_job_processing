# Project progress

## Deployment handoff and final review — 2026-12-08

The user requested completion of remaining work, then explicitly deferred deployment until they supply settings and say to proceed. No remote push, live migration or application redeployment is authorized during this hold. No Git remote or real-provider settings were present at inspection.

- Reproduced a duplicate-delivery bug: a fresh delivery could execute immediately after a transient failure, bypassing Retry-After/backoff recorded only in queue state.
- Added an additive third migration with job_operations.next_attempt_at. Failure persistence now records a durable jittered backoff/provider deadline; claims defer without consuming an attempt until eligible. Tests cover original/replay runs, ordinary backoff, eligibility after expiry and clearing the deadline on success.
- Added verified PostgreSQL TLS and optional CA-file support for PostgreSQL/Redis. Verification remains mandatory and minimum TLS version is 1.2. Local certificate directory is excluded from Git and Docker build contexts. Configuration tests do not constitute a remote TLS handshake test.
- Added docs/DEPLOYMENT.md with configuration, provider contract, release sequence and explicit hold. The bundled Compose overlay remains a local-infrastructure configuration.
- Final verification: `npm test` passed 36 tests across 7 suites. The full integration command (`POSTGRES_PORT=15432 REDIS_PORT=16379 node --env-file=.env.example --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --testMatch=**/*.integration.js`) passed 43 tests across 7 suites. `npm audit` reported zero vulnerabilities. `git check-ignore` confirmed `.env` and local certificates are excluded. Tests use disposable databases; the third migration has not been applied to the main application database. Existing local commit `69204cd` was observed; no remote push or deployment was performed.

## Reliability follow-up — 2026-12-08

- Reproduced a publisher hang: stale-message removal for cancellation/rescheduling had no Redis deadline. The regression test failed with `hung` before the fix.
- Applied the existing OUTBOX_PUBLISH_TIMEOUT_MS deadline to queue removals; the outbox command now records a retryable failure and publishes successfully after recovery. Durable cancellation remains intact.
- Added OUTBOX_SHUTDOWN_MS (default 30000) to bound publisher drain/cleanup on signals.
- Worker shutdown now always attempts infrastructure cleanup even when BullMQ close fails, sanitizes errors and terminates residual handles after cleanup failure. Added tests for drain ordering and worker/infrastructure/both failures.
- Initial integration attempt could not connect because local services were stopped. Restarted PostgreSQL/Redis using existing volumes and ports, then reproduced and fixed the actual bug.
- `npm test`: 6 suites, 33 tests passed. Full integration command: 7 suites, 40 tests passed, including real worker crash recovery. No dependencies, schema or API contracts changed.
- Updated README, architecture notes and continuation checkpoint. Docker image rebuild and full application startup succeeded with the validated source. Readiness returned HTTP 200; independent health checks reported PostgreSQL, Redis and all queues healthy with one heartbeat per worker type. Changed process modules passed syntax checks; Git whitespace check passed.

## Final implementation review — 2026-12-08

Phases 5–12 are implemented and validated. Historical phase sections remain as the audit trail.

- [x] Three reusable BullMQ queues, deterministic event IDs, delays, retries/retention, health and cleanup.
- [x] Job submission/status with validation, canonical fingerprints, atomic 24-hour idempotency and outbox/history writes.
- [x] Publisher with SKIP LOCKED, expiring claims, unique owner tokens, retry metadata and publication deadlines.
- [x] Independently runnable email/report/webhook workers, durable attempts, lease renewal and fenced completion.
- [x] Local email simulation, configurable HTTP email gateway, CSV reports and allowlisted webhook delivery.
- [x] Transient/permanent classification, exponential jittered retries, Retry-After gate, attempt exhaustion and durable DLQ.
- [x] DLQ list/inspect/discard/replay, replay request idempotency, finite admission and independent run history.
- [x] Scheduling, cancellation and rescheduling with job-row arbitration and schedule-version fencing.
- [x] Queue-wide per-type rate limits, independent concurrency, PostgreSQL backlog admission, bounded shutdown and expiring worker heartbeats.
- [x] Independent operational health CLI, explicit recovery dry-run/apply and bounded idempotency cleanup.
- [x] Additive management migration (schedule version, replay key/fingerprint and discard reason); still exactly eight application tables.
- [x] Full Docker application overlay, local API/provider tests, worker-process crash test, CI configuration, API/OpenAPI and architecture documentation.
- [x] Repeatable benchmark with actual measured local results saved in docs/BENCHMARK_RESULTS.json.

### Validation evidence

- Final validation after dependency maintenance: `npm test -- --coverage` passed 5 suites / 29 unit/API/provider tests. All integration tests passed 7 suites / 39 tests. Unit-only coverage was 61.66% of lines in loaded files; it does not include the separate integration suite and is not claimed as total project coverage.
- Actual worker SIGKILL test: provider accepts effect, worker is killed before persistence, another worker recovers after lock/lease expiry; two requests use one provider key, one simulated effect, original interrupted attempt preserved.
- Isolated unavailable-Redis publisher check passed, preserving outbox intent and completing after reconnecting to the real test queue. Database-failure readiness/submission behavior is covered with injected errors. A proposed shared-container outage command was blocked by automatic policy; no shared service was stopped for that test. Used isolated fault injection instead.
- Docker image built with production dependencies; full stack started successfully. Local email and CSV report completed through containerized API/publisher/workers. Health CLI showed PostgreSQL, Redis, all three queues healthy and one heartbeat per worker type.
- Docker validation left two local demonstration jobs/artifacts in the project database/volume. No actual email was sent.
- Migration CLI ran twice after deployment: `0 applied, 2 already applied` each time. Cleanup CLI deleted 0 expired keys; reconciliation dry-run returned an empty list.
- Syntax checks passed for 52 JavaScript files. OpenAPI JSON parsed with 10 documented paths. Compose config and Git whitespace checks passed; .env/.env.production/var remain ignored and no real .env exists.
- Benchmark: 100 jobs per run, 10 concurrent submitters, simulated 5ms provider. Concurrency 1: 18.02 completions/sec, 243ms acceptance p95; concurrency 5: 40.71/sec, 164ms p95. Local Windows/Node24 + Docker measurements, not production capacity.
- Full npm audit initially reproduced 18 moderate Jest transitive findings; production audit found 0. Pinned Node24-compatible glob 15.0.2/minimatch 11.0.11 overrides were installed; full audit now reports 0. Jest test discovery, unit tests, coverage and integration suites passed with the overrides. Production image rebuilt successfully with npm ci --omit=dev (0 vulnerabilities).
- Full Compose stack rebuilt/restarted with final code; migration service exited successfully. API is exposed on localhost:13000, PostgreSQL on 15432, Redis on 16379. No remote service was deployed.

### Deployment-specific work and limits

Remote provider credentials, authenticated/TLS Redis and real email delivery have not been integration-tested. HTTP email uses an explicitly configurable JSON gateway contract. Local email is a simulation, CSV output is local/shared-volume storage. No authentication, frontend or automatic reconciliation/cleanup daemon was added. GitHub Actions configuration exists but has not run remotely; files remain uncommitted and unpushed. Manual recovery is bounded to 100 candidate events per invocation; application histories are retained. Read docs/ARCHITECTURE.md for guarantees and limits.

## Historical intermediate checkpoint — 2026-12-08

User authorized completion of remaining phases without pasting further prompts. See IMPLEMENTATION_PLAN.md for the roadmap.

- Phase 5: centralized lazy email/report/webhook queues, shared producer Redis, configurable retries/backoff/retention, deterministic caller IDs, delayed options, per-queue health and ordered shutdown implemented. Unit tests: 24 passed; real Redis queue test: 1 passed.
- Phase 6: submission and scoped status endpoints, validation, canonical SHA-256 fingerprints, client/key advisory locking, atomic expiry replacement and job/key/outbox/history transaction implemented. Liveness alias and PostgreSQL-only readiness implemented.
- Phase 7: outbox publisher polls with SKIP LOCKED, unique per-claim lease tokens, stable event IDs, bounded retry backoff and sanitized failures. Redis calls happen outside transactions.
- Submission/publisher integration suite: 6 tests passed in a disposable PostgreSQL database. Covers 12 concurrent duplicate submissions, fingerprint conflict, scope isolation, expiry, transactional rollback, concurrent publication, expired leases, duplicate publication IDs, Redis failure and stale acknowledgement fencing.
- A test fixture initially used two different clock_timestamp values for exact 24-hour expiry; corrected to CURRENT_TIMESTAMP. On resume Docker was stopped, causing connection failures; Docker restarted and the suite passed.
- Redis Compose now explicitly enables AOF/everysec/noeviction and was recreated successfully.
- Current work: dedicated worker execution and durable operation ownership. No live external provider calls made.

## Phase 1 — Repository and backend structure

- [x] Initialize Git and npm project with JavaScript ES Modules.
- [x] Separate API, database, queues, publisher, workers and shared utilities.
- [x] Document email, report and webhook workload modules.
- [x] Add environment placeholders and Git/Docker ignore rules.
- [x] Add Express application, server startup and liveness endpoint.
- [x] Add independently runnable publisher and worker placeholders.
- [x] Configure Jest and npm process scripts.
- [x] Add Docker image definition and local PostgreSQL/Redis Compose services.
- [x] Document setup and architecture.

## Pending implementation

- [x] PostgreSQL connection pool and migration infrastructure (Phase 2).
- [x] Application schema and the eight application tables (Phase 3).
- [x] Redis connection infrastructure (Phase 4).
- [x] BullMQ queue definitions.
- [x] Job submission API and durable job records.
- [x] Transactional outbox and publisher implementation.
- [x] Email workload processing and worker.
- [x] Report workload processing and worker.
- [x] Webhook workload processing and worker.
- [x] Retry, failure handling and job lifecycle policies.
- [x] Integration tests for persistence, queues and processing.

Authentication and additional infrastructure are not part of the initial scaffold.

## Phase 2 — PostgreSQL infrastructure

- [x] Reuse `pg` with a centralized, lazy pool, environment validation and bounded timeouts.
- [x] Provide query, connectivity and shutdown helpers with sanitized error logging.
- [x] Close the API pool after HTTP shutdown; close CLI pools in finally blocks.
- [x] Add SQL migration directory, explicit npm command, transaction-scoped advisory lock and checksum tracking.
- [x] Keep application migrations empty; create only migration metadata.
- [x] Update environment placeholders and PostgreSQL setup instructions without new dependencies.
- [x] Add unit and isolated PostgreSQL integration tests.

### Phase 2 validation — 2026-12-07

- Docker CLI was present but the daemon was stopped. `docker desktop start` succeeded.
- Initial `docker compose up -d postgres` failed because Windows blocked host port 5432. Re-running with `POSTGRES_PORT=15432` succeeded using the existing Compose interpolation. No Compose file change was needed.
- `docker compose exec -T postgres pg_isready -U async_jobs -d async_jobs` initially ran before startup completed; its subsequent run reported accepting connections.
- Validation loaded `.env.example` values into the command environment and overrode the host port to 15432; no real `.env` was created.
- `npm run db:check` passed (`SELECT 1`).
- A second `npm run db:check` with a deliberately invalid password exited 1 with sanitized code `28P01`; the credential was not logged.
- `npm run db:migrate` passed twice with zero application migrations.
- `npm test`: 2 suites and 7 tests passed, including the existing API tests.
- `npm run test:db`: 1 suite and 3 tests passed against real PostgreSQL. Verified pooled parameterized queries, empty runs, tracking, concurrent execution, checksum mismatch detection, atomic failure recovery and repeat-run skipping. Disposable database and temporary fixtures were cleaned up.
- `node --check` passed for all 18 JavaScript files. `docker compose config --quiet` and `git diff --check` passed; no formatter or linter is configured.
- Direct `psql` inspection found only `public.schema_migrations` in the application database. Ignore rules still cover `.env` and `.env.production`; no `.env` exists or is tracked.
- PostgreSQL remains running on `127.0.0.1:15432`; Redis was not started.

At the end of Phase 2, application schemas, repositories, Redis/BullMQ connections and workload processing remained deferred.

## Phase 3 — Core PostgreSQL schema

- [x] Implement `20261207010000_core_schema.sql` through the existing transactional migration runner.
- [x] Create exactly eight application tables: jobs, idempotency_records, outbox_events, execution_attempts, job_operations, dlq_entries, job_replays and job_status_history.
- [x] Use UUID primary keys, TIMESTAMPTZ timestamps, JSONB payload/metadata and the agreed constrained status vocabularies.
- [x] Add client-scoped idempotency uniqueness and exactly 24-hour expiry with a cleanup index.
- [x] Add outbox lease/retry fields and operation ownership/fencing fields.
- [x] Enforce attempt/operation identity separately for original and replay runs with partial unique indexes.
- [x] Add same-job/run composite FKs, deferred circular references, finite positive attempt limits and historical record protection.
- [x] Add lookup, due-event, lease recovery, expiry, DLQ and history indexes.
- [x] Document implementation choices and application-level responsibilities in `src/database/SCHEMA.md`.
- [x] Extend `npm run test:db` to include isolated schema integration tests.

### Phase 3 validation — 2026-12-07

- Used the existing PostgreSQL Compose container on host port 15432 with example configuration loaded into the process environment; no real `.env` was created.
- `npm run db:migrate`: first run applied the core migration; second run reported `0 applied, 1 already applied`.
- `npm test`: 2 suites, 7 tests passed, preserving all existing API/unit tests.
- Final `npm run test:db`: 2 suites, 19 tests passed (3 existing infrastructure tests and 16 schema tests). Disposable databases were removed afterward.
- Tests cover all eight tables/UUID PKs, all 15 FK relationships, repeated migration object identity, statuses, duplicate idempotency keys, exact expiry and cleanup, run-scoped attempts/operations, provider-key uniqueness, nullable-run integrity, deferred FK resolution, replay/DLQ chains, append-only history, lease/count/time checks and important indexes.
- An expanded test run exposed millisecond-versus-microsecond precision in test fixture timestamps; fixtures now use PostgreSQL CURRENT_TIMESTAMP. The corrected suite passed; no applied migration was edited to resolve it.
- Direct `docker compose exec -T postgres psql ...` catalog inspection confirmed all eight application tables plus schema_migrations and 15 FKs. Test records were confined to disposable databases.
- `node --check` passed for all 19 JavaScript files. `docker compose config --quiet` and `git diff --check` passed. No formatter/linter is configured.
- No architectural deviations or additional application tables. Documented implementation choices include generated run IDs for NULL-safe composite FKs, provider-scoped key uniqueness, NO ACTION parent deletion and an append-only status-history trigger.

### Remaining after Phase 3

Repositories, submission/replay transactions, transition arbitration, fingerprint conflict handling, expiry cleanup, consumed attempt-budget checks, lease claiming/renewal/fenced writes, provider calls, publisher/workers and Redis/BullMQ connections are intentionally unimplemented. Replay admission policy beyond each run's finite attempt budget remains application work. No schema validation failures remain. The previously recorded Jest development-dependency audit findings were not reassessed in this phase.

## Phase 4 — Redis infrastructure

- [x] Reuse installed ioredis with centralized lazy producer/dedicated worker connection management.
- [x] Add environment configuration for address, DB, optional credentials/TLS, connect timeout, producer retries and health/shutdown deadlines.
- [x] Keep workers compatible with blocking BullMQ operations: unlimited per-request retries, no command/socket timeout, no key prefix.
- [x] Handle connection errors without exposing credentials and use capped reconnection delays.
- [x] Provide independent real PING/PONG health checks with isolated, bounded probes and cleanup.
- [x] Integrate PostgreSQL and Redis cleanup after HTTP draining, attempting both even if one fails.
- [x] Keep Redis optional at API startup; no new public endpoint or queue/worker logic.
- [x] Document setup and split Redis/PostgreSQL integration commands.

### Phase 4 validation — 2026-12-08

- Initial `docker compose up -d redis` could not bind occupied host port 6379. Repeated with `REDIS_PORT=16379`; startup succeeded without modifying Compose. `docker compose exec -T redis redis-cli ping` returned PONG.
- `npm run redis:check` passed against local Compose Redis on 16379.
- `npm test`: 3 suites, 20 tests passed (including existing API/PostgreSQL unit tests).
- `npm run test:redis`: 1 suite, 3 tests passed for actual connectivity, producer/worker client lifecycle and recovery after disconnecting only the test client's own connection.
- `npm run db:check` passed, and `npm run test:db` passed 2 suites / 19 tests against PostgreSQL on 15432.
- With `REDIS_PORT=1` and a 300 ms probe deadline, `npm run redis:check` exited 1 as expected while `npm run db:check` still passed. `npm start` on port 13000 succeeded and `Invoke-WebRequest http://localhost:13000/health` returned HTTP 200 with status ok. The validation API was then stopped.
- No dependencies or database migrations changed. No real `.env` was created. Local Redis and PostgreSQL containers remain available on 16379 and 15432 respectively.
- `node --check` passed for all 26 JavaScript files; Compose configuration and Git whitespace checks passed. Environment-file ignore rules remain active. No formatter/linter is configured.

No architecture deviations. Authenticated/TLS Redis is configurable but was not tested against a remote deployment. BullMQ queues, publisher/workers, job submission, coordination/locking behavior and repository logic remain deferred. Prior Jest development-dependency audit findings were not reassessed.

## Phase 1 validation — 2026-12-07

- Dependency installation succeeded; `package-lock.json` records the resolved tree.
- `npm start` launched the API; `Invoke-WebRequest http://localhost:3000/health` returned HTTP 200 and `{"status":"ok"}`. The validation server was then stopped.
- `npm run start:publisher`, `npm run start:worker:email`, `npm run start:worker:report` and `npm run start:worker:webhook` all printed their identity and exited successfully.
- `npm test`: 1 suite, 2 tests passed.
- `docker compose config --quiet` passed. Image build and container startup were not performed.
- `git check-ignore .env .env.production node_modules` confirmed ignore rules; `Test-Path .env` returned false and `git ls-files .env` returned no files.
- Repository file inventory was reviewed; `git diff --check` passed (new scaffold files remain uncommitted).
- `npm audit --omit=dev` found zero production vulnerabilities. Full installation audit reports 18 moderate vulnerabilities in Jest's transitive development dependencies. `npm audit fix` and the suggested Jest 30.4.2 version did not resolve them; the current Jest version was restored and tests rerun successfully. Upstream development dependency fixes remain pending.
