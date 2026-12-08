# Core PostgreSQL schema

Retry migration `20261208030000_operation_retry_schedule.sql` adds nullable `job_operations.next_attempt_at`, constrained not to precede operation creation. Retry eligibility is committed with transient failure and checked before a new claim; this applies to original and replay runs without changing table relationships.

Additive management migration `20261208020000_job_management.sql` adds `jobs.schedule_version`, paired replay `idempotency_key`/`request_fingerprint` fields with a unique per-DLQ-entry index, and `dlq_entries.discard_reason`. It adds no tables. See `docs/ARCHITECTURE.md` for implemented transition, ownership and replay admission rules; original phase-3 deferred responsibilities below describe the schema's initial scope.

Migration: `20261207010000_core_schema.sql`. The eight application tables use UUID primary keys with PostgreSQL's built-in `gen_random_uuid()`, TIMESTAMPTZ timestamps and JSONB payload/metadata fields. No extensions or additional application tables are required. PostgreSQL remains the durable source of truth; delivery is at-least-once.

| Table                 | Responsibility and key relationships                                                                                                                                                                    |

| `jobs`                | Original submission, client scope, workload type, current original-run status, JSONB payload/version, priority, schedule, positive attempt limit and lifecycle timestamps.                              |
| `idempotency_records` | Client-scoped key, fingerprint and original job. Composite FK enforces the same client scope as the job. Multiple keys may reference a job.                                                             |
| `outbox_events`       | Job event and JSONB payload, publishing state, attempt count, next retry time, lease owner/expiry, last error and publication time.                                                                     |
| `execution_attempts`  | Original or replay run, run-scoped attempt number, worker/queue/BullMQ identity, outcome/error details, duration, JSONB metadata and timestamps.                                                        |
| `job_operations`      | Original or replay run's side-effect identity, provider key/fingerprint, ownership lease, fencing generation, provider reference/result metadata and error.                                             |
| `dlq_entries`         | Job/run, final attempt, failure summary, attempt total, disposition and resolution timestamps. Multiple entries can reference an attempt; historical entries are retained.                              |
| `job_replays`         | Original job, source DLQ entry, optional unique scheduling outbox event, requester/reason, separate status, finite positive attempt limit and timestamps. Multiple replays may reference one DLQ entry. |
| `job_status_history`  | Original job's status changes, nullable initial status, source/reason and optional same-run attempt/replay context. Mutation guard rejects UPDATE, DELETE and TRUNCATE.                                 |

## Status vocabularies

- Jobs and history: `queued`, `scheduled`, `processing`, `retrying`, `completed`, `failed`, `cancelled`.
- Replays: `pending`, `processing`, `completed`, `failed`, `cancelled`.
- Outbox: `pending`, `publishing`, `published`, `failed`.
- Attempts: `processing`, `succeeded`, `failed`.
- Operations: `pending`, `in_progress`, `succeeded`, `failed`.
- DLQ: `open`, `replayed`, `discarded`.

CHECK constraints validate values, not transition order. Original-job transition arbitration and inserting a history row in the same transaction remain future application responsibilities. Replay updates must not reset the original job status. The append-only guard is a schema protection, not a history-writing trigger.

## Run identity, relationships and retention

`replay_id IS NULL` means the original run. Attempts, DLQ entries and status history have a stored generated `run_id = COALESCE(replay_id, job_id)`. This is an FK helper: original runs use the job UUID, replay runs use the replay UUID. A replay cannot have the same UUID as its own job. Composite `(id, job_id, run_id)` attempt references prevent a DLQ/history row from accidentally pointing to an attempt in a different job or run, including when replay_id is NULL. Composite replay, DLQ and outbox references enforce the same original job throughout.

The tables are created before the replay-to-DLQ FK is added. Circular/run references are `DEFERRABLE INITIALLY IMMEDIATE`: normal inserts validate immediately, while a transaction can explicitly use `SET CONSTRAINTS ALL DEFERRED` for out-of-order inserts and must resolve every link before commit. The replay-to-outbox link is optional during construction and unique when present; there is no reverse FK. Normal acceptance/replay transactions must create their required event before committing.

Foreign keys use PostgreSQL's default `NO ACTION` deletion/update behavior. Deleting a parent cannot silently erase or detach history. Idempotency rows may be deleted independently for expiry cleanup. General job/outbox/DLQ retention policies are not implemented, and an outbox event referenced by a replay cannot be deleted independently. The normal replay flow references a pre-existing source DLQ entry; causal validation remains application logic.

## Uniqueness, leases and expiry

- Idempotency is unique on `(client_id, idempotency_key)` regardless of expiry. `expires_at` defaults to and must equal `created_at + INTERVAL '24 hours'`. Backdated explicit timestamps must supply a matching expiry. The expiry index is time-independent. Application code must atomically retire/replace expired records and compare fingerprints; HTTP reuse/conflict behavior is not implemented here.
- Attempt numbers are positive, with separate original `(job_id, attempt_number)` and replay `(replay_id, attempt_number)` partial unique indexes.
- Operation identity is `(job/run, operation_type, provider)`, enforced with separate original/replay partial unique indexes. Use a distinct operation_type for distinct side effects within a run. `(provider, provider_idempotency_key)` is also unique, keeping keys distinct across runs. Provider names should identify the provider/account namespace if multiple accounts are introduced.
- Owner and expiry must both be present or both absent. Publishing/in-progress statuses require ownership. Operation generations are nonnegative BIGINTs, start at zero, and must be positive when claimed. Expiry is checked against creation time, never the moving current time.
- Schema constraints cannot enforce fencing on arbitrary writes. Future claims must increment the generation atomically; renewals and writes must match owner, expected generation and an unexpired lease. External calls stay outside transactions. This phase does not implement claims, publication, retries, cleanup or external idempotency.
- Positive `max_attempts`/`attempt_limit` integers bound each run's budget. Enforcing consumed budgets and deciding whether another replay request is permitted require transactional application logic; no global replay-count policy was supplied.

## Index coverage

Indexes cover client/time and status job lookup, scheduled jobs, idempotency expiry, due/failed outbox retries, publisher lease recovery, published-event cleanup, attempts by job/run/time, operation lease recovery, open DLQ entries, replay source/job lookup and job history by time. FK lookup indexes support run/attempt relationships. JSONB GIN indexes are intentionally omitted until concrete payload-query requirements exist.

## Validation

`npm run test:db` runs migration infrastructure tests and schema tests in separate disposable databases. Schema fixtures never enter the project database. Tests exercise all table/PK/FK definitions, status vocabularies, 24-hour expiry, original/replay uniqueness, same-job/run integrity, deferred references, append-only history, numerical/lease/time checks and key index definitions. A second migration run verifies unchanged PostgreSQL object identities.
