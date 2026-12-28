# HTTP API

Base URL: `http://localhost:3000`. Job/DLQ requests require `X-Client-ID` (1–64 characters). This is a caller-supplied scope, not authentication. JSON limit: 256 KiB. Domain responses use `{success:true,data:...}`; errors use `{success:false,error:{code,message}}`.

| Method | Path | Success |
| --- | --- | --- |
| POST | `/api/v1/jobs` | 202 new; 200 identical duplicate |
| GET | `/api/v1/jobs` | 200 paginated jobs |
| GET | `/api/v1/jobs/:jobId` | 200 summary |
| GET | `/api/v1/jobs/:jobId/details` | 200 details and recent history |
| GET | `/api/v1/monitoring/overview` | 200 monitoring overview |
| POST | `/api/v1/jobs/:jobId/cancel` | 200 |
| PATCH | `/api/v1/jobs/:jobId/schedule` | 200 |
| GET | `/api/v1/dlq` | 200 paginated entries |
| GET | `/api/v1/dlq/:dlqId` | 200 summary |
| POST | `/api/v1/dlq/:dlqId/replay` | 202 new; 200 identical duplicate |
| POST | `/api/v1/dlq/:dlqId/discard` | 200 |
| GET | `/health/live` | 200 |
| GET | `/health/ready` | 200 PostgreSQL available; 503 otherwise |

`/health` remains a liveness alias. The summary endpoint omits execution history and payload; use the details endpoint for those fields.

## Submission

Require JSON and `Idempotency-Key` (1–128 characters). Fields: `type`, `payload`, optional `priority` (integer 1–10, default 5; smaller positive values execute first), optional future `scheduledAt` with timezone. Type normalizes to lowercase. Unknown fields are rejected; attempt policies are server-controlled.

```json
{"type":"email","payload":{"to":"recipient@example.test","subject":"Hello","text":"Message"},"priority":5}
```

```json
{"type":"report","payload":{"rows":[{"name":"Example","amount":42}]}}
```

```json
{"type":"webhook","payload":{"url":"https://configured.example/hook","body":{"event":"example"}}}
```

Email limits: recipient 254, subject 998, text 100000 characters. Reports: at most 10000 flat objects with scalar/null values. Webhook URL max 2048 and body must be an object; the worker checks configured origins and DNS/IP restrictions.

Same client/key/fingerprint returns the existing job for 24 hours, including after its schedule passes. Different fingerprint returns 409. Expired keys can create new jobs. Fingerprints cover normalized type, payload, priority and schedule; object key order is ignored, array order matters.

Summary fields: `jobId`, `type`, `status`, `priority`, `scheduledAt`, `createdAt`, `updatedAt`, `startedAt`, `completedAt`, `cancelledAt`. Status values: queued, scheduled, processing, retrying, completed, failed, cancelled.

Acceptance follows the PostgreSQL transaction commit and works while Redis is down. PostgreSQL failure or workload backlog limits return 503. After an ambiguous response, retry with the same key.

## Scheduling

Cancel needs no body and is idempotent for already cancelled jobs. Reschedule body: `{ "scheduledAt": "2027-01-01T10:00:00Z" }` (choose a future date). Only queued/scheduled jobs with no prior start are eligible; otherwise 409. Unknown or differently scoped records return 404. Database locks arbitrate execution races; the outbox coordinates queue changes.

## DLQ

List query fields: `status=open|replayed|discarded`, `jobType=email|report|webhook`, `limit=1..100` (default 20), opaque `cursor`. Returns newest-first `{entries,pagination:{limit,hasMore,nextCursor}}`. Pass nextCursor unchanged. Empty list is 200.

Entries contain job/run/final-attempt IDs, type, status, sanitized failure reason, error class, total attempts, moved/resolved times and discard reason. Inspect also returns `replayAvailable`; admission can still fail due to limits or concurrent work.

Replay requires `Idempotency-Key` and optional `{ "reason": "Provider recovered", "attemptLimit": 3 }`. Default 3, maximum 10 unless configured otherwise. Key identity is scoped to the DLQ entry and retained with replay history. Same key/body returns existing replay; changed body returns 409. Only open entries can replay. Default limits: one active replay per job, five lifetime replays. Original-job status/history never resets. A failed replay creates a new DLQ entry. Response fields: replayId, jobId, dlqId, status, attemptLimit, createdAt.

Discard accepts optional `{ "reason": "No longer needed" }`, maximum 2000 characters, only for open entries. No records are deleted.

## Explorer and monitoring

All three routes require `X-Client-ID` and return `{success:true,data:...}`.

- `GET /api/v1/jobs` accepts `limit` (1–100), `cursor`, `type`, `status` and exact UUID `jobId`. Returns `entries` with job summaries, original-run attempt count, maximum attempts and summed attempt duration in milliseconds, plus `pagination` with `limit`, `hasMore` and `nextCursor`.
- `GET /api/v1/jobs/:jobId/details` returns the job summary, payload, `maxAttempts`, and recent `attempts`, `history`, `operations` and `replays`. Each collection is limited to 100 rows, ordered newest first. History and operation fields use PostgreSQL column names. Replay runs are included and distinguished by replay ID.
- `GET /api/v1/monitoring/overview` returns client-scoped `total`, `counts`, `dlq`, and `lastMinute` metrics. Throughput counts original jobs completed or failed in the last minute. Rates are fractions from 0 to 1, or null with no finishes. Average duration is per finished original-run attempt. `queues` and `workers` describe the whole Redis namespace, with `queueScope: "global"`. Worker availability reflects heartbeat scanning and may be unknown.

## Demo simulation

Set `DEMO_SIMULATION=true` on the API and all workers for the demo deployment. Workers then use synthetic providers for email, reports and webhooks. No provider requests or artifacts are produced by those adapters. Leave this setting disabled for normal processing.

Submission accepts an optional top-level `simulation` value of `success`, `retry` or `permanent` in demo mode. The default is success. Retry fails the first attempt and succeeds on the next. Permanent failure enters the DLQ immediately. A replay simulates provider recovery and succeeds in its new run. Demo admission permits up to 200 new jobs per type per rolling minute across client scopes; duplicate requests do not consume that allowance.

Client IDs remain caller supplied. Scoping separates queries by the supplied ID but does not establish visitor identity. A publicly accessible deployment needs a way to assign and verify each visitor's scope before private job data can be considered isolated. Queue and worker statistics are shared across the namespace.

## Errors and health

400 invalid input/identifier/JSON; 404 absent or differently scoped record; 409 identity/state conflict; 413 oversized JSON; 415 unsupported submission media type; 503 database/backpressure; 500 unexpected failure. Raw provider errors, credentials, SQL and stacks are not returned.

Liveness ignores dependencies. Readiness requires PostgreSQL only. Use `npm --prefix backend run health:check` for independent Redis, queue and worker-heartbeat information.
