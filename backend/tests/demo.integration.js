import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { getPool, closePool } from '../src/database/pool.js';
import { databaseConfig } from '../src/database/config.js';
import { runMigrations } from '../src/database/migrate.js';
import { createJobService } from '../src/modules/jobs/service.js';
import { createManagement } from '../src/modules/jobs/management.js';
import { validateSubmission } from '../src/modules/jobs/validation.js';
import { createMonitoring } from '../src/modules/jobs/monitoring.js';
import { createAdapter } from '../src/modules/providers.js';
import { createPublisher } from '../src/publisher/publisher.js';
import { createQueueManager } from '../src/queue/queues.js';
import { closeRedis } from '../src/queue/redis.js';
import { createExecution } from '../src/workers/execution.js';
import { startWorker } from '../src/workers/runtime.js';

const name = `demo_test_${randomUUID().replaceAll('-', '')}`;
const prefix = `demo-test-${randomUUID()}`;
const oldPrefix = process.env.QUEUE_PREFIX;
process.env.QUEUE_PREFIX = prefix;
const env = { ...process.env, DEMO_SIMULATION: 'true', QUEUE_PREFIX: prefix, JOB_BACKOFF_MS: '10' };
const types = ['email','report','webhook'];
const payloads = {
  email: { to: 'demo@example.test', subject: 'Demo', text: 'Demo' },
  report: { rows: [{ amount: 42 }] },
  webhook: { url: 'https://example.test/hook', body: { demo: true } },
};
let database, created, jobs, management, publisher;
const workers = [];
const queues = createQueueManager({ env });
beforeAll(async () => {
  await getPool().query(`CREATE DATABASE "${name}"`); created = true;
  database = new pg.Pool({ ...databaseConfig(), database: name });
  await runMigrations({ database });
  jobs = createJobService(database, env);
  management = createManagement(database, env);
  publisher = createPublisher({ database, env, publish: (...args) => queues.add(...args) });
  for (const type of types) {
    const worker = startWorker(type, { env, execution: createExecution({ database, env }), adapter: createAdapter(type, env) });
    workers.push(worker);
    await worker.waitUntilReady();
  }
}, 20000);
afterAll(async () => {
  await Promise.all(workers.map(worker => worker.close()));
  try { for (const type of types) await queues.get(type).obliterate({ force: true }); }
  finally {
    await queues.close(); await closeRedis();
    if (database) await database.end();
    if (created) await getPool().query(`DROP DATABASE "${name}"`);
    await closePool();
    if (oldPrefix === undefined) delete process.env.QUEUE_PREFIX; else process.env.QUEUE_PREFIX = oldPrefix;
  }
}, 20000);
async function publishAll() { while (await publisher.tick()) {} }
async function waitFor(id, status, replay = false) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const table = replay ? 'job_replays' : 'jobs';
    const row = (await database.query(`SELECT status FROM ${table} WHERE id=$1`, [id])).rows[0];
    if (row?.status === status) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${status}`);
}
test('real pipeline uses sandbox providers for success, retries, DLQ and replay', async () => {
  const submit = async (type, simulation) => {
    const input = validateSubmission({ type, payload: payloads[type], simulation }, env);
    return (await jobs.submit('demo-test', randomUUID(), input)).job;
  };
  for (const type of types) {
    const success = await submit(type, 'success');
    const retry = await submit(type, 'retry');
    const permanent = await submit(type, 'permanent');
    await publishAll();
    await waitFor(success.jobId, 'completed');
    await waitFor(retry.jobId, 'completed');
    await waitFor(permanent.jobId, 'failed');
    const op = (await database.query('SELECT provider,provider_reference FROM job_operations WHERE job_id=$1', [success.jobId])).rows[0];
    expect(op.provider).toBe(`${type}-sandbox`);
    expect(op.provider_reference).toMatch(/^sandbox-run-/);
    expect((await database.query('SELECT status FROM execution_attempts WHERE job_id=$1 ORDER BY attempt_number', [retry.jobId])).rows).toEqual([{ status: 'failed' }, { status: 'succeeded' }]);
    const dlq = (await database.query('SELECT id FROM dlq_entries WHERE job_id=$1', [permanent.jobId])).rows[0];
    const replay = await management.replay('demo-test', dlq.id, randomUUID());
    await publishAll(); await waitFor(replay.replay.replayId, 'completed', true);
    expect((await database.query('SELECT status FROM dlq_entries WHERE id=$1', [dlq.id])).rows[0].status).toBe('replayed');
  }
  await new Promise(resolve => setTimeout(resolve, 5500));
  const overview = await createMonitoring({ database, queueManager: queues })('demo-test');
  expect(overview.total).toBe(9);
  expect(overview.workers.counts).toEqual({ email: 1, report: 1, webhook: 1 });
  for (const type of types) expect(overview.queues[type].healthy).toBe(true);
}, 45000);
