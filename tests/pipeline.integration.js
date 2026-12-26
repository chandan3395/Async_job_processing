import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Worker } from 'bullmq';
import { getPool, closePool } from '../src/database/pool.js';
import { databaseConfig } from '../src/database/config.js';
import { runMigrations } from '../src/database/migrate.js';
import { createJobService } from '../src/modules/jobs/service.js';
import { validateSubmission } from '../src/modules/jobs/validation.js';
import { createPublisher } from '../src/publisher/publisher.js';
import { createQueueManager } from '../src/queue/queues.js';
import { createRedisConnection, closeRedis, createRedisManager } from '../src/queue/redis.js';
import { createExecution } from '../src/workers/execution.js';
import { createProcessor } from '../src/workers/runtime.js';
import { ProcessingError } from '../src/modules/providers.js';
import { createManagement } from '../src/modules/jobs/management.js';
import { reconcile } from '../src/publisher/reconcile.js';

const name = `pipeline_${randomUUID().replaceAll('-', '')}`;
const env = { ...process.env, QUEUE_PREFIX: `test-${randomUUID()}`, JOB_BACKOFF_MS: '10' };
let database, jobs, execution, publisher, created;
const queues = createQueueManager({ env });
const workers = [];
const calls = [];
beforeAll(async () => {
  await getPool().query(`CREATE DATABASE "${name}"`); created = true;
  database = new pg.Pool({ ...databaseConfig(), database: name });
  await runMigrations({ database });
  jobs = createJobService(database, env);
  execution = createExecution({ database, env });
  publisher = createPublisher({ database, publish: (...args) => queues.add(...args), remove: (...args) => queues.remove(...args), env });
  for (const type of ['email', 'report', 'webhook']) {
    const adapter = { provider: 'test', timeoutMs: 1000, execute: async (payload, context) => {
      calls.push({ type, key: context.key });
      if (payload.subject === 'permanent') throw new ProcessingError('Rejected by test provider', { permanent: true });
      if (payload.subject === 'exhausted' || (payload.subject === 'transient' && calls.filter((c) => c.key === context.key).length === 1)) throw new ProcessingError('Temporary test outage');
      return { reference: context.key };
    } };
    const worker = new Worker(type, createProcessor({ type, execution, adapter }), { connection: createRedisConnection('worker'), prefix: env.QUEUE_PREFIX, concurrency: 3 });
    worker.on('error', () => {});
    workers.push(worker);
    await worker.waitUntilReady();
  }
}, 20000);
afterAll(async () => {
  await Promise.all(workers.map((w) => w.close()));
  try { for (const type of ['email', 'report', 'webhook']) await queues.get(type).obliterate({ force: true }); }
  finally {
    await queues.close(); await closeRedis();
    if (database) await database.end();
    if (created) await getPool().query(`DROP DATABASE "${name}"`);
    await closePool();
  }
}, 20000);
async function submit(type = 'email', subject = 'success') {
  const payload = type === 'email' ? { to: 'test@example.test', subject, text: 'test' } : type === 'report' ? { rows: [{ a: 1 }] } : { url: 'https://example.test/hook', body: { a: 1 } };
  return (await jobs.submit('test', randomUUID(), validateSubmission({ type, payload }))).job;
}
async function waitFor(id, status) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const row = (await database.query('SELECT * FROM jobs WHERE id=$1', [id])).rows[0];
    if (row.status === status) return row;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Job did not reach ${status}`);
}
test('all three workloads complete through durable submission, publisher, Redis and dedicated workers', async () => {
  for (const type of ['email', 'report', 'webhook']) {
    const job = await submit(type);
    await publisher.tick();
    await waitFor(job.jobId, 'completed');
    const attempts = (await database.query('SELECT * FROM execution_attempts WHERE job_id=$1', [job.jobId])).rows;
    expect(attempts).toHaveLength(1); expect(attempts[0].status).toBe('succeeded');
    const op = (await database.query('SELECT * FROM job_operations WHERE job_id=$1', [job.jobId])).rows[0];
    expect(op.status).toBe('succeeded'); expect(op.lease_owner).toBeNull();
    // Even a differently named duplicate delivery cannot repeat a finished operation.
    await queues.add(type, { jobId: job.jobId }, { jobId: `duplicate-${randomUUID()}` });
  }
}, 15000);
test('transient failure retries with the same provider key; permanent failure creates a durable DLQ', async () => {
  const transient = await submit('email', 'transient'); await publisher.tick(); await waitFor(transient.jobId, 'completed');
  expect(calls.filter((c) => c.key === `run-${transient.jobId}`)).toHaveLength(2);
  const attempts = (await database.query('SELECT status FROM execution_attempts WHERE job_id=$1 ORDER BY attempt_number', [transient.jobId])).rows;
  expect(attempts).toEqual([{ status: 'failed' }, { status: 'succeeded' }]);
  const permanent = await submit('email', 'permanent'); await publisher.tick(); await waitFor(permanent.jobId, 'failed');
  const dlq = (await database.query('SELECT * FROM dlq_entries WHERE job_id=$1', [permanent.jobId])).rows;
  expect(dlq).toHaveLength(1); expect(dlq[0].total_attempts).toBe(1); expect(dlq[0].error_class).toBe('permanent');
}, 15000);
test('overlapping workers respect leases and stale owners cannot finish after a new generation claims', async () => {
  const job = await submit();
  const data = { jobId: job.jobId, queueName: 'email', bullmqJobId: 'direct-test', workerId: 'worker', provider: 'test' };
  const first = await execution.claim(data);
  expect(first.action).toBe('execute');
  expect((await execution.claim(data)).action).toBe('defer');
  await database.query("UPDATE job_operations SET lease_expires_at=created_at+interval '1 microsecond' WHERE id=$1", [first.operation.id]);
  const second = await execution.claim(data);
  expect(Number(second.operation.lease_generation)).toBe(2);
  expect(await execution.renew(first)).toBe(false);
  expect(await execution.finish(first, { result: { reference: 'stale' } })).toEqual({ stale: true });
  await execution.finish(second, { result: { reference: 'current' } });
  expect((await database.query('SELECT provider_reference FROM job_operations WHERE id=$1', [second.operation.id])).rows[0].provider_reference).toBe('current');
  expect((await jobs.get('test', job.jobId)).status).toBe('completed');
  expect((await database.query('SELECT status FROM execution_attempts WHERE job_id=$1 ORDER BY attempt_number', [job.jobId])).rows).toEqual([{ status: 'failed' }, { status: 'succeeded' }]);
});

test.each(['original', 'replay'])('duplicate deliveries cannot bypass provider Retry-After for an %s run', async (run) => {
  const job = await submit();
  const data = { jobId: job.jobId, queueName: 'email', bullmqJobId: 'retry-original', workerId: 'test', provider: 'test' };
  if (run === 'replay') {
    const original = await execution.claim(data);
    await execution.finish(original, { failure: new ProcessingError('Original failure', { permanent: true }) });
    const entry = (await database.query('SELECT id FROM dlq_entries WHERE job_id=$1', [job.jobId])).rows[0];
    data.replayId = (await createManagement(database).replay('test', entry.id, randomUUID())).replay.replayId;
  }
  const first = await execution.claim(data);
  await execution.finish(first, { failure: new ProcessingError('Rate limited', { retryAfterMs: 60000, code: 'HTTP_429' }) });
  const duplicate = await execution.claim({ ...data, bullmqJobId: 'retry-duplicate' });
  expect(duplicate.action).toBe('defer');
  expect(duplicate.until).toBeGreaterThan(Date.now() + 50000);
  expect((await database.query('SELECT count(*)::int AS count FROM execution_attempts WHERE job_id=$1 AND replay_id IS NOT DISTINCT FROM $2::uuid', [job.jobId, data.replayId || null])).rows[0].count).toBe(1);
  await database.query('UPDATE job_operations SET next_attempt_at=CURRENT_TIMESTAMP WHERE id=$1', [first.operation.id]);
  const eligible = await execution.claim({ ...data, bullmqJobId: 'retry-eligible' });
  expect(eligible.action).toBe('execute');
  expect(eligible.attempt.attempt_number).toBe(2);
  await execution.finish(eligible, { result: { reference: 'recovered' } });
  expect((await database.query('SELECT next_attempt_at FROM job_operations WHERE id=$1', [first.operation.id])).rows[0].next_attempt_at).toBeNull();
  expect((await jobs.get('test', job.jobId)).status).toBe(run === 'replay' ? 'failed' : 'completed');
});

test('ordinary exponential backoff is durable even before BullMQ records the failed delivery', async () => {
  const durable = createExecution({ database, env: { JOB_BACKOFF_MS: '10000' } });
  const job = await submit();
  const data = { jobId: job.jobId, queueName: 'email', bullmqJobId: 'backoff', workerId: 'test', provider: 'test' };
  const first = await durable.claim(data);
  await durable.finish(first, { failure: new ProcessingError('Temporary failure') });
  const duplicate = await durable.claim(data);
  expect(duplicate.action).toBe('defer');
  expect(duplicate.until).toBeGreaterThan(Date.now() + 4000);
  await database.query('UPDATE job_operations SET next_attempt_at=CURRENT_TIMESTAMP WHERE id=$1', [first.operation.id]);
  await durable.finish(await durable.claim(data), { result: { reference: 'recovered' } });
});

test('DLQ replay is idempotent, bounded, preserves original state and creates its own run', async () => {
  const job = await submit('email', 'permanent');
  while (await publisher.tick()) { /* drain original submissions, including prior direct execution */ }
  await waitFor(job.jobId, 'failed');
  const management = createManagement(database, { ...env, MAX_REPLAYS_PER_JOB: '1' });
  const entry = (await database.query('SELECT id FROM dlq_entries WHERE job_id=$1', [job.jobId])).rows[0];
  const beforeHistory = (await database.query('SELECT count(*) FROM job_status_history WHERE job_id=$1', [job.jobId])).rows[0].count;
  const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 5 }, () => management.replay('test', entry.id, key, { reason: 'test replay', attemptLimit: 2 })));
  expect(results.filter((r) => r.created)).toHaveLength(1);
  expect(new Set(results.map((r) => r.replay.replayId)).size).toBe(1);
  await expect(management.replay('test', entry.id, key, { reason: 'different' })).rejects.toMatchObject({ status: 409 });
  await publisher.tick();
  const replayId = results[0].replay.replayId;
  const deadline = Date.now() + 5000;
  let replay;
  do {
    replay = (await database.query('SELECT * FROM job_replays WHERE id=$1', [replayId])).rows[0];
    if (replay.status === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  expect(replay.status).toBe('failed');
  expect((await jobs.get('test', job.jobId)).status).toBe('failed');
  expect((await database.query('SELECT count(*) FROM job_status_history WHERE job_id=$1', [job.jobId])).rows[0].count).toBe(beforeHistory);
  const operations = (await database.query('SELECT provider_idempotency_key FROM job_operations WHERE job_id=$1', [job.jobId])).rows;
  expect(new Set(operations.map((r) => r.provider_idempotency_key)).size).toBe(2);
  const nextEntry = (await database.query('SELECT id FROM dlq_entries WHERE replay_id=$1', [replayId])).rows[0];
  await expect(management.replay('test', nextEntry.id, randomUUID())).rejects.toMatchObject({ status: 409 });
  expect((await management.discard('test', nextEntry.id, { reason: 'No further replay' })).status).toBe('discarded');
  await expect(management.inspect('other', nextEntry.id)).rejects.toMatchObject({ status: 404 });
  const page = await management.list('test', { limit: '1' });
  expect(page.entries).toHaveLength(1); expect(page.pagination.hasMore).toBe(true);
  const next = await management.list('test', { limit: '1', cursor: page.pagination.nextCursor });
  expect(next.entries[0].dlqId).not.toBe(page.entries[0].dlqId);
}, 15000);

test('cancellation and rescheduling fence old queue deliveries and reject changes after execution starts', async () => {
  const management = createManagement(database);
  const input = validateSubmission({ type: 'email', payload: { to: 'test@example.test', subject: 'scheduled', text: 'body' }, scheduledAt: new Date(Date.now() + 60000).toISOString() });
  const first = (await jobs.submit('test', randomUUID(), input)).job;
  await publisher.tick();
  await management.cancel('test', first.jobId);
  await publisher.tick();
  expect((await jobs.get('test', first.jobId)).status).toBe('cancelled');
  expect(calls.filter((c) => c.key === `run-${first.jobId}`)).toHaveLength(0);
  const second = (await jobs.submit('test', randomUUID(), input)).job;
  await publisher.tick();
  await management.reschedule('test', second.jobId, { scheduledAt: new Date(Date.now() + 200).toISOString() });
  const stale = await execution.claim({ jobId: second.jobId, scheduleVersion: 0, queueName: 'email', bullmqJobId: 'stale', workerId: 'test', provider: 'test' });
  expect(stale.action).toBe('skip');
  await publisher.tick();
  await waitFor(second.jobId, 'completed');
  expect(calls.filter((c) => c.key === `run-${second.jobId}`)).toHaveLength(1);
  await expect(management.cancel('test', second.jobId)).rejects.toMatchObject({ status: 409 });
}, 15000);

test('attempt exhaustion creates one DLQ and Redis data loss is explicitly recoverable from published outbox', async () => {
  const failed = await submit('email', 'exhausted'); await publisher.tick(); await waitFor(failed.jobId, 'failed');
  expect(calls.filter((c) => c.key === `run-${failed.jobId}`)).toHaveLength(3);
  expect((await database.query('SELECT total_attempts FROM dlq_entries WHERE job_id=$1', [failed.jobId])).rows).toEqual([{ total_attempts: 3 }]);
  const scheduled = (await jobs.submit('test', randomUUID(), validateSubmission({ type: 'email', payload: { to: 'test@example.test', subject: 'recovery', text: 'body' }, scheduledAt: new Date(Date.now() + 60000).toISOString() }))).job;
  await publisher.tick();
  const event = (await database.query('SELECT * FROM outbox_events WHERE job_id=$1', [scheduled.jobId])).rows[0];
  await queues.remove('email', `event-${event.id}`); // Simulated loss of only this test job.
  const dry = await reconcile({ database, queueManager: queues });
  expect(dry).toContainEqual({ eventId: event.id, jobId: scheduled.jobId, queueState: 'missing', action: 'recovery_candidate' });
  expect((await database.query('SELECT status FROM outbox_events WHERE id=$1', [event.id])).rows[0].status).toBe('published');
  await reconcile({ database, queueManager: queues, apply: true });
  await publisher.tick();
  expect(await (await queues.get('email').getJob(`event-${event.id}`)).getState()).toBe('delayed');
}, 15000);

test('a publisher pointed at unavailable Redis retains intent and recovers without stopping shared infrastructure', async () => {
  const offlineEnv = { ...env, REDIS_HOST: '127.0.0.1', REDIS_PORT: '1', REDIS_CONNECT_TIMEOUT_MS: '100', REDIS_SHUTDOWN_TIMEOUT_MS: '200', OUTBOX_PUBLISH_TIMEOUT_MS: '200' };
  const silent = { error() {}, warn() {} };
  const redis = createRedisManager({ env: offlineEnv, logger: silent });
  const offlineQueues = createQueueManager({ connection: redis.getProducer, env: offlineEnv, logger: silent });
  const offlinePublisher = createPublisher({ database, publish: (...args) => offlineQueues.add(...args), env: offlineEnv });
  const job = await submit();
  try {
    await offlinePublisher.tick();
    expect((await jobs.get('test', job.jobId)).status).toBe('queued');
    expect((await database.query('SELECT status FROM outbox_events WHERE job_id=$1', [job.jobId])).rows[0].status).toBe('failed');
  } finally {
    await offlineQueues.close().catch(() => {});
    await redis.close();
  }
  await database.query('UPDATE outbox_events SET next_attempt_at=CURRENT_TIMESTAMP WHERE job_id=$1', [job.jobId]);
  await publisher.tick(); await waitFor(job.jobId, 'completed');
}, 15000);
