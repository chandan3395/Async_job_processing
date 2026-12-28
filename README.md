# Async Job Processing & Notification Engine

A service for asynchronous email, CSV report and webhook jobs, with a React
dashboard for exploring the processing lifecycle. Clients can submit work and
receive a job ID without waiting for the provider to finish. The service keeps
durable records of acceptance, attempts and outcomes in PostgreSQL.

The project demonstrates how to coordinate database writes with queue delivery,
handle duplicate requests and transient failures, and inspect or replay terminal
failures. Processing is **at least once**. Provider effects can be duplicated
when a failure occurs between provider acceptance and recording the result.

## Architecture at a glance

```mermaid
flowchart LR
  Client --> API[Express API]
  API --> PG[(PostgreSQL: jobs and outbox)]
  PG --> Publisher[Outbox publisher]
  Publisher --> Redis[(Redis / BullMQ)]
  Redis --> Email[Email worker]
  Redis --> Report[Report worker]
  Redis --> Webhook[Webhook worker]
  Email & Report & Webhook --> Providers[Providers or simulators]
  Email & Report & Webhook --> PG
```

The API commits the job and outbox event together. The publisher dispatches
events to BullMQ, and workers record attempts and results in PostgreSQL.
Transient failures can retry with backoff. Terminal failures create a durable
DLQ entry, and replay creates a separate run with its own attempt history.
See [architecture and recovery decisions](docs/ARCHITECTURE.md) for leases,
fencing, scheduling and recovery limits.

## Technology and capabilities

- Node.js 24+, JavaScript ES modules and Express for the backend.
- PostgreSQL for durable jobs, idempotency, outbox events and lifecycle history.
- Redis and BullMQ for queues, delayed work and worker coordination.
- React, TypeScript, Vite and React Router for the dashboard.
- Jest for backend tests, Node's test runner for frontend logic and Docker Compose
  for the local service stack.
- Configurable worker concurrency and rate limits, bounded retries, operation
  leases and fencing, scheduling, cancellation, DLQ discard and replay.
- Local simulation, a configurable HTTP email provider and Resend are available.
  Demo simulation uses synthetic providers for all three workload types.

## Dashboard

| Interface | What it demonstrates |
| --- | --- |
| Workload Generator | Submits bounded workloads and shows observed processing progress. |
| Architecture Flow | Explains the components and the success, retry and DLQ paths. |
| Job Explorer | Lists and filters jobs and displays attempts, status history and operations. |
| Dead Letter Queue | Inspects failed runs and supports replay and discard. |

The dashboard uses the backend API for operational data. Start it with the local
demo stack below. See the [frontend guide](frontend/README.md) for Vite settings.

## Local frontend demonstration

From the repository root, start the backend with the demo overlay. It forces
synthetic email, report and webhook providers for the application processes.
Use local database and Redis settings for this command. The migration service
applies migrations to the configured database before application startup.
The root `.env` remains unchanged.

```powershell
docker compose -f compose.yaml -f compose.app.yaml -f compose.demo.yaml up -d --build --wait
if (!(Test-Path frontend/.env)) { Copy-Item frontend/.env.example frontend/.env }
npm --prefix frontend ci
# Match this to the host PORT in the root .env if it differs from 3000.
$env:API_PROXY_TARGET = 'http://localhost:3000'
npm --prefix frontend run dev
```

The Vite proxy uses `VITE_API_BASE_URL=/backend` from `frontend/.env`.
The frontend runs in a separate terminal process. To stop the demo while
preserving volumes, run `docker compose -f compose.yaml -f compose.app.yaml -f compose.demo.yaml stop`.
Use the same Compose files when inspecting or stopping the demo.

## Local setup

For host-based development, install Node.js 24+ and Docker Desktop with Compose.
From the repository root, run `npm --prefix backend ci` and `npm --prefix frontend ci`.
Copy `backend/.env.example` to the ignored root `.env` only if it does not already
exist. Use local PostgreSQL and Redis settings for the commands below. If host
ports differ from the defaults, match the backend configuration to the published
ports. Changing Compose variables does not change an existing database volume.

```sh
docker compose up -d --wait
npm --prefix backend run db:migrate
npm --prefix backend start
```

Start each independently in another terminal:

```sh
npm --prefix backend run start:publisher
npm --prefix backend run start:worker:email
npm --prefix backend run start:worker:report
npm --prefix backend run start:worker:webhook
```

The commands above are run separately from the repository root. The backend scripts load the root `.env` when present. Start the frontend with `npm --prefix frontend run dev`. All five backend processes stay running. API startup and durable acceptance do not require Redis. `/health/live` (also `/health`) checks liveness; `/health/ready` checks PostgreSQL. Migrations run explicitly, never on API startup.

## Full Docker deployment

```sh
docker compose -f compose.yaml -f compose.app.yaml up --build -d
```

The overlay builds one image, applies migrations, then starts API, publisher and three workers. Container connections use internal ports 5432/6379 regardless of host mappings. The API binds localhost on `${PORT:-3000}`. Artifacts use a named volume; the image runs as the Node user.

```sh
docker compose -f compose.yaml -f compose.app.yaml logs -f api publisher email-worker
docker compose -f compose.yaml -f compose.app.yaml stop api publisher email-worker report-worker webhook-worker
```

This stops application processes and preserves infrastructure/data. `docker compose down` stops infrastructure without deleting named volumes.

## Submit a job

POST `/api/v1/jobs`, with `Content-Type: application/json`, `X-Client-ID: demo`, and `Idempotency-Key: first-email`:

```json
{"type":"email","payload":{"to":"person@example.test","subject":"Hello","text":"Demo"}}
```

Returns 202 and a jobId. Repeat the same key/body for 200 with the existing job; change the body for 409. GET `/api/v1/jobs/<jobId>` with the same X-Client-ID to inspect status.

Default email mode is **local simulation**: writes `var/artifacts/run-<id>.email.json`, sends no email. Reports write CSV. Webhooks require configured destinations. HTTP email mode requires a configured JSON gateway. For Resend, set `EMAIL_MODE=resend`, `RESEND_API_KEY` and `EMAIL_FROM` in your local environment. Use a verified sender for production. Resend retains idempotency keys for 24 hours, so retries outside that window can send duplicates. See the [API guide](docs/API.md) for the current routes and the [OpenAPI file](docs/openapi.json) for a partial specification.

## Layout

| Directory | Responsibility |
| --- | --- |
| `backend/src/api` | Routes and API process lifecycle |
| `backend/src/database` | Pool, transactions, migrations, health and cleanup |
| `backend/src/queue` | Redis manager, three queues and shutdown |
| `backend/src/publisher` | Leased outbox and explicit reconciliation |
| `backend/src/workers` | Independent entry points, execution attempts and fenced operations |
| `backend/src/modules/jobs` | Submission, idempotency, scheduling, DLQ and replay |
| `backend/src/modules/email`, `report`, `webhook` | Workload processors |
| `backend/src/shared` | Configuration, provider HTTP protections, artifacts and cleanup |
| `backend/tests` | Unit/API, database, Redis, pipeline and worker-crash tests |
| `backend/scripts` | Repeatable local benchmark |
| `frontend` | React and Vite application, shared UI and API client |
| `docs` | API, architecture, recovery and measured results |

See [architecture](docs/ARCHITECTURE.md), [schema](backend/src/database/SCHEMA.md), [progress](PROJECT_PROGRESS.md) and [checkpoint](IMPLEMENTATION_PLAN.md).

## Configuration

`backend/.env.example` lists every variable. Pools are lazy and per process. Redis producer requests have finite retries; workers use unlimited connection retries with no restrictive command timeout. Queue objects close before shared connections.

| Settings | Defaults / behavior |
| --- | --- |
| `JOB_MAX_ATTEMPTS`, `JOB_BACKOFF_MS` | 3 attempts, exponential 1000 ms base with 50% jitter |
| `QUEUE_PREFIX` | `bull`; use distinct prefixes for isolated deployments/tests |
| Completed/failed retention | 1/7 days, each capped at 10000 records |
| Outbox lease/publish timeout/poll | 30000/5000/500 ms |
| `OUTBOX_SHUTDOWN_MS` | 30000 ms; bounded drain, then publishing-lease recovery |
| Operation lease/provider timeout | 30000/10000 ms |
| Email/report/webhook concurrency | 5/1/5 |
| Per-type rate limits | 10 starts per 1000 ms, shared across queue workers |
| Worker lock/stalled interval/shutdown | 30000 ms each |
| Backpressure | 10000 pending jobs per type or 1-hour oldest queued/retrying job |
| Replay limits | 5 lifetime runs, at most 10 attempts per replay |
| `EMAIL_MODE` | `local` simulation, `http` gateway or `resend` |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend credential and verified sender |
| `EMAIL_HTTP_URL`, `EMAIL_HTTP_TOKEN` | JSON gateway and optional bearer credential |
| `WEBHOOK_ALLOWED_ORIGINS` | Exact comma-separated destination origins |
| `ALLOW_PRIVATE_PROVIDER_URLS` | false; development-only local HTTP opt-in |
| `ARTIFACT_DIRECTORY` | `var/artifacts`, ignored by Git |

Redis Compose enables AOF/everysec/noeviction, with unauthenticated localhost bindings. Remote clients support `POSTGRES_TLS=true` and `REDIS_TLS=true`, with certificate verification and minimum TLS 1.2. Optional `POSTGRES_TLS_CA_FILE` / `REDIS_TLS_CA_FILE` specify PEM CA files; paths must exist inside the process/container. These flags do not enable TLS on Compose servers. Keep local certificates under ignored `certs/`. No API authentication exists: X-Client-ID is a scope, not identity verification. Use a controlled environment. See [deployment handoff](docs/DEPLOYMENT.md).

## Validation and operations

```sh
npm --prefix backend test
npm --prefix backend run test:db
npm --prefix backend run test:redis
npm --prefix backend run test:queues
npm --prefix backend run test:integration
npm --prefix backend run db:check
npm --prefix backend run redis:check
npm --prefix backend run health:check
npm --prefix backend run db:cleanup
npm --prefix backend run jobs:reconcile
npm --prefix backend run jobs:reconcile -- --apply
npm --prefix backend run benchmark
```

Unit tests need no external services; provider tests create local HTTP servers. Integration tests require PostgreSQL with CREATEDB permission and Redis. They create disposable databases/unique Redis prefixes and remove their own fixtures. The crash test kills only its own child worker. Tests send no actual email or external provider requests. Jest's ESM warning is expected.

`health:check` independently reports dependencies, queue counts and worker heartbeats. `db:cleanup` removes at most 1000 expired idempotency keys. Reconciliation is bounded/manual: dry-run first and read the architecture notes. Histories are never purged automatically.

`benchmark` runs 100 jobs per sample using a simulated 5 ms provider and worker concurrency 1 versus 5. It writes [measured results](docs/BENCHMARK_RESULTS.json); this is not production capacity.

Migrations use filename/checksum tracking, advisory locking and a transaction. Repeated runs skip applied files. No destructive rollback exists; add migrations instead of editing applied ones.

CI runs Node 24 tests with Compose on GitHub Actions; no remote CI execution is implied by local validation. No formatter/linter is installed. Patched `glob` and `minimatch` overrides address Jest's transitive audit findings; keep these pins until upstream Jest resolves patched versions, and rerun tests/coverage when changing them. See progress for actual audit results.
