# Architecture and reliability decisions

```mermaid
flowchart LR
  Client --> API[Express API]
  API --> PG[(PostgreSQL)]
  PG --> Publisher[Leased outbox publisher]
  Publisher --> Redis[(Redis / BullMQ)]
  Redis --> Email[Email worker]
  Redis --> Report[Report worker]
  Redis --> Webhook[Webhook worker]
  Email & Report & Webhook --> PG
  Email --> Provider[Resend, HTTP gateway or local simulation]
  Report --> Files[CSV artifacts]
  Webhook --> Destination[Allowlisted HTTP destination]
  Email & Report & Webhook --> Sandbox[Synthetic providers in demo mode]
```

## Submission and ownership

The API commits a job, a 24-hour idempotency record, initial status history and an outbox event together. It never enqueues directly. A transaction-scoped advisory lock serializes a client/key identity, including expiration replacement. Canonical JSON fingerprints ignore object-key order. Same identity/fingerprint returns 200; a mismatch returns 409. Client IDs are caller-supplied scopes, not authenticated identities.

New submissions also serialize admission per workload type. PostgreSQL pending counts and oldest queued/retrying age enforce backpressure even while Redis is unavailable. Identical accepted requests remain readable during backpressure. Future scheduled jobs count toward capacity but do not age as overdue queued jobs.

The publisher claims one event at a time with SKIP LOCKED and a 30-second lease. Each claim gets a unique token; acknowledgement and failure updates require that token and an unexpired lease. Redis publication is outside the transaction and has a 5-second caller deadline. A timed-out underlying Redis operation might still finish later: deterministic event IDs and durable worker coordination handle this ambiguity.

The same Redis deadline bounds removal of stale queue messages during cancellation/rescheduling. A stalled removal leaves the outbox command retryable instead of hanging the publisher. Publisher shutdown has its own configurable 30-second deadline. Worker shutdown attempts infrastructure cleanup even if BullMQ close rejects; a failed cleanup terminates remaining process handles, leaving ordinary lease/stalled-job recovery to handle unfinished work.

## Execution and external effects

Dedicated workers consume `email`, `report` and `webhook` queues. PostgreSQL job-row locks arbitrate cancellation, schedule changes and execution claims. Run-scoped operations carry a renewable lease, owner and incrementing generation. Every result update checks all three and expiry. Attempts interrupted by expired leases are preserved as failed attempts and consume the finite run budget.

An expired lease does not stop an old process or retract an HTTP request. Provider calls are outside transactions. Automatic retries reuse `run-<job-or-replay-UUID>` as provider idempotency identity; replay uses a new UUID. A provider must implement that key correctly to suppress duplicate external effects. Local email writes a simulated JSON artifact, reports write CSV with formula escaping, and local outputs use deterministic names plus temporary-file rename.

This is **at-least-once processing**, never exactly once. PostgreSQL success and provider acceptance cannot be committed atomically. BullMQ IDs suppress repeat queue insertion only while the queue record remains retained. Retention defaults are 1 day/10,000 completed and 7 days/10,000 failed entries, cleaned lazily by BullMQ.

Demo simulation selects synthetic adapters for email, reports and webhooks.
Otherwise the email adapter supports local artifacts, a configurable HTTP gateway
or Resend. Resend retains idempotency keys for 24 hours, so a later retry can
duplicate delivery. Provider acceptance does not establish inbox delivery.

## Retry and replay

Migration `20261208030000_operation_retry_schedule.sql` adds nullable `job_operations.next_attempt_at`. Transient failure commits a jittered exponential retry deadline (capped at one hour) together with its outcome; a larger provider Retry-After, capped at one hour, takes precedence. Claims check this timestamp using PostgreSQL time before starting another attempt. Duplicate deliveries and Redis recovery therefore cannot bypass the original or replay run's delay. BullMQ still manages delivery backoff and its shared Retry-After gate; either gate may extend the wait. A successful result or a new eligible claim clears the durable deadline. No new tables or processes are introduced.

Default delivery attempts: 3. Default exponential backoff: 1 second with 50% jitter. Timeouts, network errors, HTTP 408/425/429 and 5xx are transient; other non-2xx responses are permanent. Retry-After delays are capped at one hour and apply a shared queue rate-limit gate. Rate limiting is queue-wide across worker instances; configure each workload for its provider quota. Durable attempt limits may end a run earlier after crash recovery.

Permanent or exhausted executions atomically record failure and create an application DLQ entry. Original-job status remains `failed` during and after replay. Each replay has separate attempts and operation ownership. Replay requests are idempotent per `(dlq_entry_id, Idempotency-Key)` for the lifetime of retained replay history; submission's 24-hour retention does not apply to replay history. At most one replay is active per job, default lifetime limit 5 replay runs, per-replay attempt limit at most 10. A failed replay creates a new DLQ entry. `replayed` means replay accepted, not replay succeeded.

## Scheduling

Queued or scheduled jobs may be changed only before any execution starts. Every schedule change/cancellation increments `schedule_version` and writes an outbox command. Old queue messages cannot claim the new version. Workers also check the current database time schedule before processing. Rescheduling publishes a new version and removes older inactive queue messages. Active-message removal races are resolved by PostgreSQL; cancellation cannot undo work already started.

The additive `20261208020000_job_management.sql` migration adds schedule version, replay key/fingerprint and discard reason. It adds no tables and does not alter the original applied migration. Same-status reschedules retain their durable outbox event; history records status changes only.

## Recovery and observability

Redis uses AOF, `appendfsync everysec`, `noeviction`, and a named volume. This reduces data loss; it is not high availability or zero-loss storage. A published event whose Redis job is later lost needs explicit reconciliation. `jobs:reconcile` defaults to dry-run and checks at most 100 published candidate records per invocation. It skips active operation leases and terminal durable runs. `--apply` resets missing jobs for publication; terminal Redis records are removed first and require another pass. It does not reset durable job state or erase history. Large backlogs need a deliberately extended recovery query/tool rather than assuming this bounded command scans everything.

Infrastructure errors before a worker claim or during result persistence defer the queue job without calling the provider again immediately. Lease expiry handles ambiguous outcomes. If repeated stalls exhaust BullMQ's own stalled limit before a durable terminal result exists, use reconciliation after the outage; there is no automatic reconciliation daemon.

`health:check` reports PostgreSQL, Redis, queue counts and worker heartbeat counts independently. Heartbeats expire in 15 seconds; they indicate recent process/Redis connectivity, not proof every provider is healthy. `/health/ready` depends only on PostgreSQL. Outcome logs contain IDs and event names, not payloads or provider secrets. API and workers drain on shutdown, then queue objects close before shared Redis connections. Forced shutdown after 30 seconds relies on ordinary recovery.

## Scope and operational limits

One repository, five long-running backend Node processes, PostgreSQL, Redis and a React dashboard. No separate metrics service is required. The dashboard uses the HTTP API for job, DLQ and monitoring data, and the CLI also exposes queue metrics. Authentication/authorization is deliberately absent: deploy only in a controlled environment. The Docker API binds localhost by default.

Email HTTP mode is a configurable JSON gateway contract, not a vendor-specific SDK. Its provider must accept `{to,subject,text}`, optional bearer token, and Idempotency-Key. Remote credentials/TLS and real delivery require deployment-specific validation. Webhooks require exact configured origins, HTTPS, public resolved addresses, pinned DNS and no redirects. A development-only opt-in permits local test servers. Provider configuration should remain stable for outstanding runs; changing providers mid-run can weaken external deduplication.

Application histories are intentionally retained. `db:cleanup` removes up to 1,000 expired submission keys per invocation. Schedule it externally if needed. No periodic cleanup/reconciliation daemon or database-history purge is included. Protect artifact storage and backups according to the payloads you accept.
